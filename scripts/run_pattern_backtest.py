"""チャートパターン（フェーズ10C）のバックテストを実行し、docs/data/<市場>_pattern_backtest.json に書き出す。

使い方:  python scripts/run_pattern_backtest.py --market jp   （または us）
  --cache DIR   取得した株価をこのフォルダに保存し、次回はそれを使う（scripts/build_zukan_examples.py と共通）

既存のバックテスト（scripts/run_backtest.py）の結果は書き換えない。数え方は同じ:
  ・サインの翌営業日の始値で買い、h 営業日後の終値で売った騰落率
  ・古い8年と直近2年に分ける。手数料・税金は含まない。今の構成銘柄だけで検証している（成績は実際より良く出る）
あわせて、既存の検出（ダブル／トリプル・アイランド）に条件を足した場合の比較も出す（判定は変えない）。
"""
from __future__ import annotations

import argparse
import copy
import datetime as dt
import json
import sys
import time
from pathlib import Path

import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "scripts"))

import markets  # noqa: E402
from markets import fetch  # noqa: E402
from screener import backtest as bt  # noqa: E402
from screener import chart_patterns as cp  # noqa: E402
from screener import zukan as zk  # noqa: E402
from screener.config import load_thresholds  # noqa: E402
from run_backtest import Collector  # noqa: E402
from build_zukan_examples import cached_prices  # noqa: E402

DATA = ROOT / "docs" / "data"
# 既存の検出に条件を足した場合の比較（zukan.contrarian_events の clear = 形がはっきりしているもの）
COMPARE = ["double_bottom", "triple_bottom", "double_top", "triple_top", "island_bottom", "island_top"]


def stop_rates(events, df) -> dict:
    """図鑑の実例と同じ分け方（20営業日以内に損切りの目安を割ったらダマシ）での内訳の件数。"""
    out = {"good": 0, "bad": 0, "flat": 0}
    for e in events:
        r = zk.outcome(df, e["i"], e["side"], e["stop"])
        if r is not None:
            out[r["result"]] += 1
    return out


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--market", required=True, choices=["jp", "us"])
    parser.add_argument("--cache", type=Path, default=None)
    args = parser.parse_args()

    market = markets.get(args.market)
    cfg = load_thresholds(market.key)
    b = cfg["backtest"]
    now = dt.datetime.now(dt.timezone.utc)
    as_of = fetch.last_completed_session(market, now)
    split = pd.Timestamp(as_of) - pd.DateOffset(years=b["test_years"])
    start = pd.Timestamp(as_of) - pd.DateOffset(years=b["years"])
    horizons = b["horizons"]
    started = time.time()

    universe, frames = cached_prices(market, f"universe_{market.key}.csv", as_of, b["years"], args.cache)
    print(f"[{market.key}・パターン検証] {len(frames)} 銘柄")
    col = Collector(horizons)
    rates = {k: {"good": 0, "bad": 0, "flat": 0} for k in [*cp.LABELS, *COMPARE, *[f"{k}_clear" for k in COMPARE]]}
    for code, df in frames.items():
        is_test = np.asarray(df.index >= split)
        forward = bt.forward_returns(df, horizons)
        drawdown = bt.worst_drawdown(df, b["main_horizon"])
        col.add("baseline", np.ones(len(df), dtype=bool), is_test, forward, drawdown)
        found = cp.all_patterns(df, cfg)
        old = zk.contrarian_events(df, cfg)
        # アイランドボトムは判定の条件を変えたので、比較の「変える前」は条件なしで数え直す
        raw = copy.deepcopy(cfg)
        raw["island"].update({"bottom_min_days": 1, "bottom_low_zone": False})
        old["island_bottom"] = zk.contrarian_events(df, raw)["island_bottom"]
        groups = {**found, **{k: old[k] for k in COMPARE}, **{f"{k}_clear": [e for e in old[k] if e["clear"]] for k in COMPARE}}
        for key, events in groups.items():
            mask = np.zeros(len(df), dtype=bool)
            for e in events:
                mask[e["i"]] = True
            col.add(key, mask, is_test, forward, drawdown)
            for r, v in stop_rates(events, df).items():
                rates[key][r] += v

    result = {
        "market": market.key,
        "label": market.label,
        "as_of": as_of.isoformat(),
        "generated_at": now.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "period": {"start": start.strftime("%Y-%m-%d"), "split": split.strftime("%Y-%m-%d"), "end": as_of.isoformat()},
        "universe": market.universe_name,
        "stocks": len(frames),
        "horizons": horizons,
        "main_horizon": b["main_horizon"],
        "config": cfg["chart_patterns"],
        "labels": cp.LABELS,
        "sell": sorted(cp.SELL_KEYS | {"double_top", "triple_top", "island_top", "double_top_clear", "triple_top_clear", "island_top_clear"}),
        "signals": {key: col.stats(key) for key in ["baseline", *cp.LABELS]},
        "compare": {key: {"all": col.stats(key), "clear": col.stats(f"{key}_clear"), "rates_all": rates[key], "rates_clear": rates[f"{key}_clear"]}
                    for key in COMPARE},
        "rates": {key: rates[key] for key in cp.LABELS},
    }
    path = DATA / f"{market.key}_pattern_backtest.json"
    path.write_text(json.dumps(result, ensure_ascii=False, allow_nan=False, separators=(",", ":")) + "\n", encoding="utf-8")
    print(f"[{market.key}・パターン検証] 完了: {path.name}（{path.stat().st_size // 1024} KB, {time.time() - started:.0f}秒）")
    h = str(b["main_horizon"])
    base = result["signals"]["baseline"]
    print(f"  {'いつ買っても':20s} 古い8年 {base['train']['h'][h]['mean']:+.2f}% / 直近2年 {base['test']['h'][h]['mean']:+.2f}%")
    for key, label in cp.LABELS.items():
        st = result["signals"][key]
        tr, te = st["train"]["h"][h], st["test"]["h"][h]
        fmt = lambda s: "—" if s is None else f"{s['mean']:+.2f}%（勝率{s['win']:.0f}%・{s['n']}件）"  # noqa: E731
        print(f"  {label:20s} 古い8年 {fmt(tr)} / 直近2年 {fmt(te)}")
    for key in COMPARE:
        c = result["compare"][key]
        fmt = lambda s: "—" if s is None else f"{s['mean']:+.2f}%（{s['n']}件）"  # noqa: E731
        print(f"  {key:14s} 今の条件 {fmt(c['all']['train']['h'][h])}/{fmt(c['all']['test']['h'][h])}  条件を足す {fmt(c['clear']['train']['h'][h])}/{fmt(c['clear']['test']['h'][h])}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
