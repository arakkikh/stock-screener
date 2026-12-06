"""図鑑（フェーズ10B）の実例を作り、docs/data/zukan/<市場>/<項目>.json に書き出す。

使い方:  python scripts/build_zukan_examples.py --market jp   （または us）
  --skip-momentum   順張り（VCP）の実例を省く（対象が約500銘柄で時間がかかるため）
  --cache DIR       取得した株価をこのフォルダに保存し、次回はそれを使う（確認のためのやり直し用）

毎日は実行しない。バックテストと同じく、手元で手動で実行する（1市場あたり数分）。
過去10年の日足から、サインが出た日を探して「うまくいった例」と「ダマシ」に分ける（分け方は screener/zukan.py）。
目で見て形が図と合わなかった実例は config/zukan_examples.yaml の exclude に書くと、次回から選ばれない。
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import pickle
import sys
import time
from collections import Counter
from pathlib import Path

import numpy as np
import pandas as pd
import yaml

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "scripts"))

import markets  # noqa: E402
from markets import fetch  # noqa: E402
from screener import backtest as bt  # noqa: E402
from screener import chart_patterns as cp  # noqa: E402
from screener import zukan as zk  # noqa: E402
from screener.config import load_thresholds  # noqa: E402
from run_backtest import load_prices  # noqa: E402

OUT = ROOT / "docs" / "data" / "zukan"
EXCLUDE_FILE = ROOT / "config" / "zukan_examples.yaml"

# 図鑑の項目 → 実例に使うサイン。kind: app = アプリで検出しているサイン / reference = 参考例（判定には使っていない）
ITEMS = {
    "double-bottom": ("double_bottom", "app"),
    "triple-bottom": ("triple_bottom", "app"),
    "double-top": ("double_top", "app"),
    "triple-top": ("triple_top", "app"),
    "island-bottom": ("island_bottom", "app"),
    "island-top": ("island_top", "app"),
    "doji": ("doji", "app"),
    "hanging-man": ("hanging_man", "app"),
    "engulfing": ("engulfing", "app"),
    "harami": ("harami", "app"),
    "gap": ("gap_up", "app"),
    "two-white": ("two_white", "app"),
    "two-black": ("two_black", "app"),
    "granville": ("bounce", "app"),
    "ma-deviation": ("cond2", "app"),
    "bollinger": ("cond3", "app"),
    "rci": ("cond4", "app"),
    "divergence": ("divergence", "app"),
    "vcp": ("breakout", "app"),
    # フェーズ10Cで追加したパターン（判定には使っていない）。複数のサインをまとめる項目はタプルで書く
    "inverse-hs": ("inverse_hs", "app"),
    "hs-top": ("hs_top", "app"),
    "cup-handle": ("cup_handle", "app"),
    "triangle": (("triangle_up", "triangle_down"), "app"),
    "flag": ("flag", "app"),
    "box": (("box_up", "box_down"), "app"),
    "golden-cross": ("golden_cross", "app"),
    "dead-cross": ("dead_cross", "app"),
    "rsi": ("rsi", "reference"),
    "macd": ("macd", "reference"),
    "stochastics": ("stochastics", "reference"),
    "adx": ("adx", "reference"),
    "parabolic": ("parabolic", "reference"),
    "ichimoku": ("ichimoku", "reference"),
    "obv": ("obv", "reference"),
    "atr": ("atr", "reference"),
}
# 結果の良し悪しで分けない項目（値動きの大きさを見る指標）
NO_RESULT = zk.INFO_KEYS


def load_exclude(market: str) -> dict:
    if not EXCLUDE_FILE.exists():
        return {}
    data = yaml.safe_load(EXCLUDE_FILE.read_text(encoding="utf-8")) or {}
    return {item: frozenset(map(str, codes or [])) for item, codes in ((data.get("exclude") or {}).get(market) or {}).items()}


def cached_prices(market, universe_file: str, as_of: dt.date, years: int, cache: Path | None):
    if cache is not None:
        path = cache / f"{market.key}_{universe_file}_{as_of}.pkl"
        if path.exists():
            return pickle.loads(path.read_bytes())
    result = load_prices(market, universe_file, as_of, years)
    if cache is not None:
        cache.mkdir(parents=True, exist_ok=True)
        path.write_bytes(pickle.dumps(result))
    return result


def collect(frames: dict, events_of, keys: set) -> dict:
    """銘柄ごとにサインを探し、結果を判定した候補を、サインごとにためる。"""
    found = {k: [] for k in keys}
    for code, df in frames.items():
        for key, events in events_of(code, df).items():
            if key not in keys:
                continue
            for e in events:
                lo, hi = zk.window_of(e, len(df))
                part = df[["open", "high", "low", "close"]].iloc[lo : hi + 1]
                if part.isna().any().any():
                    continue  # 値が欠けている日を含む（チャートが途切れるので実例に使わない）
                if (part["close"].pct_change().abs() > zk.MAX_DAILY_MOVE).any() or (part["low"] < part["close"] * (1 - zk.MAX_DAILY_MOVE)).any():
                    continue  # 1日で極端に動いた日を含む（データの異常の可能性があるので実例に使わない）
                r = zk.outcome(df, e["i"], e["side"], e["stop"])
                if r is None:
                    continue
                if key in NO_RESULT:
                    r = {**r, "result": "good"}  # 良し悪しで分けず、新しい順に選ぶ
                found[key].append({"code": code, "key": key, "date": df.index[e["i"]].strftime("%Y-%m-%d"), "result": r["result"],
                                   "ret": r["ret"], "clear": e["clear"], "event": e, "outcome": r})
    return found


def write_item(market, item: str, key: str, kind: str, cands: list, frames: dict, names: dict, cfg: dict,
               as_of: dt.date, exclude: frozenset) -> dict:
    counts = Counter(c["result"] for c in cands)
    per_kind = 3 if key in NO_RESULT else 2
    picked = zk.pick_examples(cands, per_kind=per_kind, exclude=exclude)
    build = lambda c: zk.example_payload(frames[c["code"]], c["event"], c["outcome"], c["key"], cfg, market.decimals,  # noqa: E731
                                         {"code": c["code"], "name": names.get(c["code"], c["code"]), "key": c["key"]})
    data = {
        "item": item, "key": key, "kind": kind, "market": market.key, "as_of": as_of.isoformat(),
        "horizon": zk.HORIZON, "graded": key not in NO_RESULT,
        "counts": {"total": len(cands), "good": counts["good"], "bad": counts["bad"], "flat": counts["flat"]},
        "good": [build(c) for c in picked["good"]],
        "bad": [] if key in NO_RESULT else [build(c) for c in picked["bad"]],
    }
    folder = OUT / market.key
    folder.mkdir(parents=True, exist_ok=True)
    (folder / f"{item}.json").write_text(json.dumps(data, ensure_ascii=False, allow_nan=False, separators=(",", ":")) + "\n", encoding="utf-8")
    return {"kind": kind, "key": key, **data["counts"], "examples": len(data["good"]) + len(data["bad"])}


def write_samples(folder: Path, market, found: dict, frames: dict, names: dict, cfg: dict, keys: set, per_key: int = 8) -> None:
    """確認用: パターンごとに、結果（うまくいった・ダマシ）に関係なく無作為に選んだ検出例を書き出す。"""
    rng = np.random.default_rng(10)
    folder.mkdir(parents=True, exist_ok=True)
    for key in sorted(keys):
        cands = found.get(key, [])
        picked = [cands[i] for i in sorted(rng.choice(len(cands), size=min(per_key, len(cands)), replace=False))] if cands else []
        data = [zk.example_payload(frames[c["code"]], c["event"], c["outcome"], key, cfg, market.decimals,
                                   {"code": c["code"], "name": names.get(c["code"], c["code"]), "key": key}) for c in picked]
        (folder / f"{market.key}_{key}.json").write_text(json.dumps({"total": len(cands), "examples": data}, ensure_ascii=False), encoding="utf-8")


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--market", required=True, choices=["jp", "us"])
    parser.add_argument("--skip-momentum", action="store_true")
    parser.add_argument("--cache", type=Path, default=None)
    parser.add_argument("--sample", type=Path, default=None,
                        help="確認用: 10Cのパターンごとに、結果に関係なく無作為に選んだ検出例をこのフォルダに書き出す")
    args = parser.parse_args()

    market = markets.get(args.market)
    cfg = load_thresholds(market.key)
    b = cfg["backtest"]
    as_of = fetch.last_completed_session(market, dt.datetime.now(dt.timezone.utc))
    exclude = load_exclude(market.key)
    started = time.time()

    universe, frames = cached_prices(market, f"universe_{market.key}.csv", as_of, b["years"], args.cache)
    names = dict(zip(universe["code"], universe["name"]))
    print(f"[{market.key}・図鑑] 逆張りの対象 {len(frames)} 銘柄")
    keys = {k for key, kind in ITEMS.values() for k in (key if isinstance(key, tuple) else (key,)) if k != "breakout"}
    found = collect(frames, lambda code, df: {**zk.contrarian_events(df, cfg), **zk.reference_events(df), **cp.all_patterns(df, cfg)}, keys)
    if args.sample:
        write_samples(args.sample, market, found, frames, names, cfg, set(cp.LABELS))

    index_path = OUT / market.key / "_index.json"
    index = json.loads(index_path.read_text(encoding="utf-8")) if index_path.exists() else {"items": {}}
    for item, (key, kind) in ITEMS.items():
        if key == "breakout":
            continue
        group = key if isinstance(key, tuple) else (key,)
        cands = [c for k in group for c in found[k]]
        index["items"][item] = write_item(market, item, group[0], kind, cands, frames, names, cfg, as_of, exclude.get(item, frozenset()))

    if not args.skip_momentum:
        universe_m, frames_m = cached_prices(market, f"universe_{market.key}_momentum.csv", as_of, b["years"], args.cache)
        names_m = dict(zip(universe_m["code"], universe_m["name"]))
        print(f"[{market.key}・図鑑] 順張りの対象 {len(frames_m)} 銘柄（VCP）")
        close = pd.DataFrame({c: f["close"] for c, f in frames_m.items()})
        high = pd.DataFrame({c: f["high"] for c, f in frames_m.items()})
        low = pd.DataFrame({c: f["low"] for c, f in frames_m.items()})
        passed = bt.template_history(close, high, low, cfg)
        rating = bt.rs_rating_history(close, cfg)

        def vcp_of(code, df):
            days = bt.vcp_breakout_days(df, passed[code], cfg, rating=rating[code])
            return {"breakout": zk.vcp_events(df, days["breakout"].to_numpy(), cfg)}

        found_m = collect(frames_m, vcp_of, {"breakout"})
        index["items"]["vcp"] = write_item(market, "vcp", "breakout", "app", found_m["breakout"], frames_m, names_m, cfg, as_of,
                                           exclude.get("vcp", frozenset()))

    index.update({"market": market.key, "as_of": as_of.isoformat(), "horizon": zk.HORIZON,
                  "generated_at": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")})
    index_path.write_text(json.dumps(index, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    size = sum(p.stat().st_size for p in (OUT / market.key).glob("*.json")) // 1024
    print(f"[{market.key}・図鑑] 完了: {len(index['items'])} 項目、合計 {size} KB（{time.time() - started:.0f}秒）")
    for item, x in index["items"].items():
        print(f"  {item:14s} 件数 {x['total']:6d}  うまくいった {x['good']:5d}  ダマシ {x['bad']:5d}  実例 {x['examples']}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
