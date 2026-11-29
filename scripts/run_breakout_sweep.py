"""順張りのブレイクアウトの条件と出口ルールを変えた場合の成績を比べる（基準は自動では書き換えない）。

使い方:  python scripts/run_breakout_sweep.py --market us   （または jp）

買いの条件（1つずつ変える）: 出来高の倍率、出来高を問わない、最後の押しの深さ、RS の下限、収縮の回数、山の切り上げ
出口ルール（今の買いの条件のまま変える）: 損切り%、50日線割れの手仕舞い、保有の上限、+20%での利確
結果は docs/data/<市場>_breakout_sweep.json（検証結果ページに表示）。数え方はバックテストと同じ。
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
from run_backtest import load_prices  # noqa: E402
from screener import backtest as bt  # noqa: E402
from screener import momentum as mo  # noqa: E402
from screener.config import load_thresholds  # noqa: E402

DATA = ROOT / "docs" / "data"
PERIODS = ("train", "test")

# 買いの条件: (ラベル, 変える場所, 値)。場所は ("vcp", 項目) か ("template", 項目)
SIGNAL_VARIANTS = [
    ("出来高が平均の1.2倍以上", ("vcp", "breakout_volume_ratio"), 1.2),
    ("出来高が平均の2.0倍以上", ("vcp", "breakout_volume_ratio"), 2.0),
    ("最後の押しが6%以下", ("vcp", "max_last_depth_pct"), 6),
    ("最後の押しが15%以下", ("vcp", "max_last_depth_pct"), 15),
    ("RS 80以上", ("template", "rs_min"), 80),
    ("RS 90以上", ("template", "rs_min"), 90),
    ("収縮3回以上", ("vcp", "min_contractions"), 3),
    ("山の切り上げを8%まで許す", ("vcp", "max_high_rise_pct"), 8),
]
# 出口ルール: (ラベル, 損切り%, 50日線割れで手仕舞い, 保有の上限, 利確%)
EXIT_VARIANTS = [
    ("損切りなし", None, True, None, None),
    ("損切り −5%", -5, True, None, None),
    ("損切り −10%", -10, True, None, None),
    ("50日線割れで手仕舞いしない", "current", False, None, None),
    ("保有の上限 20日", "current", True, 20, None),
    ("保有の上限 60日", "current", True, 60, None),
    ("+20%で利確", "current", True, None, 20),
]


def summarize_by_period(values_by_period):
    return {p: bt.summarize(np.concatenate(v)) if v else None for p, v in values_by_period.items()}


def collect(frames, prepared, days_of, horizons):
    """サインの日（days_of[code] = True/False の並び）について、期間別・日数別の騰落率をまとめる。"""
    out = {h: {p: [] for p in PERIODS} for h in horizons}
    count = 0
    for code in frames:
        is_test, forward = prepared[code]
        mask = days_of[code]
        count += int(mask.sum())
        for h in horizons:
            values = forward[h].to_numpy()
            out[h]["train"].append(values[mask & ~is_test])
            out[h]["test"].append(values[mask & is_test])
    return {str(h): summarize_by_period(out[h]) for h in horizons}


def trades_for(frames, prepared, days_of, cfg, stop, ma_exit, max_hold, take_pct):
    by = {p: [] for p in PERIODS}
    for code, df in frames.items():
        is_test, _ = prepared[code]
        entries = pd.Series(days_of[code], index=df.index)
        take = df["close"] * (1 + take_pct / 100) if take_pct else None
        for t in bt.simulate(df, entries, take_fixed=take, stop_pct=stop,
                             stop_flag=mo.ma_break_with_volume(df, cfg) if ma_exit else None, max_hold=max_hold):
            by["test" if is_test[t["entry_i"] - 1] else "train"].append(t)
    return {p: bt.summarize_trades(v) for p, v in by.items()}


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--market", required=True, choices=["jp", "us"])
    args = parser.parse_args()
    market = markets.get(args.market)
    cfg = load_thresholds(market.key)
    b = cfg["backtest"]
    horizons = b["momentum_horizons"]
    now = dt.datetime.now(dt.timezone.utc)
    as_of = fetch.last_completed_session(market, now)
    split = pd.Timestamp(as_of) - pd.DateOffset(years=b["test_years"])

    _, frames = load_prices(market, f"universe_{market.key}_momentum.csv", as_of, b["years"])
    close = pd.DataFrame({c: f["close"] for c, f in frames.items()})
    high = pd.DataFrame({c: f["high"] for c, f in frames.items()})
    low = pd.DataFrame({c: f["low"] for c, f in frames.items()})
    prepared = {c: (np.asarray(df.index >= split), bt.forward_returns(df, horizons)) for c, df in frames.items()}
    print(f"[{market.key}・ブレイクアウト比較] {len(frames)} 銘柄")

    def breakout_days(changed):
        passed = bt.template_history(close, high, low, changed)
        rating = bt.rs_rating_history(close, changed)
        days = {}
        for code, df in frames.items():
            flags = bt.vcp_breakout_days(df, passed[code].reindex(df.index, fill_value=False), changed, rating=rating[code])
            days[code] = (flags["breakout"].to_numpy(), flags["weak"].to_numpy())
        return passed, days

    started = time.time()
    passed, current_days = breakout_days(cfg)
    template_days = {c: passed[c].reindex(frames[c].index, fill_value=False).to_numpy(bool) for c in frames}
    strong = {c: v[0] for c, v in current_days.items()}
    any_cross = {c: v[0] | v[1] for c, v in current_days.items()}
    exit_rule = cfg["momentum"]["exit"]["stop_loss_pct"]
    hold = cfg["forward"]["breakout_max_hold"]
    print(f"  今の条件（{time.time() - started:.0f}秒）")

    signals = [
        {"label": "いつ買っても（比較の基準）", "h": collect(frames, prepared, {c: np.ones(len(f), bool) for c, f in frames.items()}, horizons)},
        {"label": "テンプレート合格中の全日", "h": collect(frames, prepared, template_days, horizons)},
        {"label": "今の条件", "current": True, "h": collect(frames, prepared, strong, horizons),
         "trades": trades_for(frames, prepared, strong, cfg, exit_rule, True, hold, None)},
        {"label": "出来高を問わない（ピボットを上抜けた日すべて）", "h": collect(frames, prepared, any_cross, horizons),
         "trades": trades_for(frames, prepared, any_cross, cfg, exit_rule, True, hold, None)},
    ]
    for label, (section, key), value in SIGNAL_VARIANTS:
        started = time.time()
        changed = copy.deepcopy(cfg)
        changed["momentum"][section][key] = value
        _, days = breakout_days(changed)
        sig = {c: v[0] for c, v in days.items()}
        signals.append({"label": label, "change": {f"momentum.{section}.{key}": value}, "h": collect(frames, prepared, sig, horizons),
                        "trades": trades_for(frames, prepared, sig, changed, exit_rule, True, hold, None)})
        print(f"  {label}（{time.time() - started:.0f}秒）")

    exits = [{"label": f"今の出口（損切り {exit_rule}%・50日線割れ・最大{hold}日）", "current": True,
              "trades": trades_for(frames, prepared, strong, cfg, exit_rule, True, hold, None)}]
    for label, stop, ma_exit, max_hold, take in EXIT_VARIANTS:
        exits.append({"label": label, "trades": trades_for(frames, prepared, strong, cfg, exit_rule if stop == "current" else stop,
                                                           ma_exit, max_hold or hold, take)})

    result = {
        "market": market.key, "as_of": as_of.isoformat(), "generated_at": now.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "period": {"split": split.strftime("%Y-%m-%d")}, "universe": market.momentum_universe_name,
        "horizons": [str(h) for h in horizons], "signals": signals, "exits": exits,
    }
    path = DATA / f"{market.key}_breakout_sweep.json"
    path.write_text(json.dumps(result, ensure_ascii=False, allow_nan=False, separators=(",", ":")) + "\n", encoding="utf-8")
    print(f"[{market.key}・ブレイクアウト比較] 完了: {path.name}（{path.stat().st_size // 1024} KB）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
