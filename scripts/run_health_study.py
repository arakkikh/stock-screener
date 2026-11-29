"""バックテストを「市場の健康状態」別に集計し直し、docs/data/<市場>_health_study.json に書き出す。

使い方:  python scripts/run_health_study.py --market jp   （または us）
  --skip-momentum   順張り（VCP）の集計を省く（時間がかかるため）

基準の指数（米国株は S&P 500、日本株は日経平均）で、2000年から日ごとに健康状態
（上昇・圧力・調整・反発）を判定し、各サインが出た日の状態ごとにその後の成績を分ける。
「上昇・圧力のときだけ順張り」「調整・反発のときだけ逆張り」などの使い方の比較も出す。
数え方はバックテストと同じ（翌営業日の始値で買う）。毎日は実行しない。
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import sys
from collections import defaultdict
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
from screener import health as hl  # noqa: E402
from screener import indicators as ind  # noqa: E402
from screener import momentum as mo  # noqa: E402
from screener.config import load_thresholds  # noqa: E402

DATA = ROOT / "docs" / "data"
PERIODS = ("all", "test")
# 集計のまとまり: 4つの状態それぞれと、使い方の比較用の組み合わせ
GROUPS = {
    "uptrend": ["uptrend"], "pressure": ["pressure"], "correction": ["correction"], "rally": ["rally"],
    "any": ["uptrend", "pressure", "correction", "rally"],
    "up_pressure": ["uptrend", "pressure"], "uptrend_only": ["uptrend"], "corr_rally": ["correction", "rally"],
}
CONTRARIAN_SIGNALS = ["entry", "count2", "cond1", "bb3"]


class ByGroup:
    def __init__(self, horizons):
        self.horizons = horizons
        self.values = defaultdict(lambda: {h: [] for h in horizons})

    def add(self, key, mask, states, is_test, forward):
        for group, members in GROUPS.items():
            in_group = np.isin(states, members)
            for period, in_period in (("all", np.ones(len(mask), dtype=bool)), ("test", is_test)):
                chosen = mask & in_group & in_period
                if chosen.any():
                    for h in self.horizons:
                        self.values[(key, group, period)][h].append(forward[h].to_numpy()[chosen])

    def stats(self, key):
        out = {}
        for group in GROUPS:
            out[group] = {}
            for period in PERIODS:
                parts = self.values.get((key, group, period))
                out[group][period] = None if not parts else {
                    str(h): bt.summarize(np.concatenate(parts[h])) if parts[h] else None for h in self.horizons
                }
        return out


def trade_stats(trades):
    return {group: {p: bt.summarize_trades([t for t in trades if t["state"] in members and (p == "all" or t["test"])]) for p in PERIODS}
            for group, members in GROUPS.items()}


def health_states(market, cfg, as_of):
    key, name, ticker, _ = market.health_indices[0]
    start = dt.date.fromisoformat(str(cfg["health"]["start"]))
    df = fetch.download_daily([ticker], as_of, period=f"{as_of.year - start.year + 1}y")[ticker]
    table = hl.compute(df[df.index >= pd.Timestamp(start)], cfg)
    print(f"[{market.key}・健康状態別] {name}: {table.index[0].date()}〜 {len(table)}営業日")
    return name, table["state"]


def run_contrarian(market, cfg, as_of, split, state):
    b = cfg["backtest"]
    _, frames = load_prices(market, f"universe_{market.key}.csv", as_of, b["years"])
    collector, trades = ByGroup(b["horizons"]), []
    for code, df in frames.items():
        states = state.reindex(df.index).to_numpy()
        is_test = np.asarray(df.index >= split)
        forward = bt.forward_returns(df, b["horizons"])
        flags = bt.signal_flags(df, cfg)
        collector.add("baseline", np.ones(len(df), dtype=bool), states, is_test, forward)
        for key in CONTRARIAN_SIGNALS:
            collector.add(key, flags[key].to_numpy(), states, is_test, forward)
        for t in bt.simulate(df, flags["entry"], take_dynamic=ind.sma(df["close"], cfg["ma"]["mid"]),
                             stop_pct=cfg["forward"]["entry_stop_pct"], max_hold=cfg["forward"]["entry_max_hold"]):
            i = t["entry_i"] - 1
            trades.append({**t, "state": states[i], "test": bool(is_test[i])})
    print(f"[{market.key}・健康状態別] 逆張り: {len(frames)} 銘柄")
    return {"stocks": len(frames), "signals": {k: collector.stats(k) for k in ["baseline"] + CONTRARIAN_SIGNALS},
            "entry_trades": trade_stats(trades)}


def run_momentum(market, cfg, as_of, split, state):
    b = cfg["backtest"]
    _, frames = load_prices(market, f"universe_{market.key}_momentum.csv", as_of, b["years"])
    close = pd.DataFrame({c: f["close"] for c, f in frames.items()})
    high = pd.DataFrame({c: f["high"] for c, f in frames.items()})
    low = pd.DataFrame({c: f["low"] for c, f in frames.items()})
    passed = bt.template_history(close, high, low, cfg)
    rating = bt.rs_rating_history(close, cfg)
    collector, trades = ByGroup(b["momentum_horizons"]), []
    for code, df in frames.items():
        states = state.reindex(df.index).to_numpy()
        is_test = np.asarray(df.index >= split)
        forward = bt.forward_returns(df, b["momentum_horizons"])
        collector.add("baseline", np.ones(len(df), dtype=bool), states, is_test, forward)
        days = bt.vcp_breakout_days(df, passed[code], cfg, rating=rating[code])
        collector.add("breakout", days["breakout"].to_numpy(), states, is_test, forward)
        for t in bt.simulate(df, days["breakout"], stop_pct=cfg["momentum"]["exit"]["stop_loss_pct"],
                             stop_flag=mo.ma_break_with_volume(df, cfg), max_hold=cfg["forward"]["breakout_max_hold"]):
            i = t["entry_i"] - 1
            trades.append({**t, "state": states[i], "test": bool(is_test[i])})
    print(f"[{market.key}・健康状態別] 順張り: {len(frames)} 銘柄")
    return {"stocks": len(frames), "signals": {k: collector.stats(k) for k in ("baseline", "breakout")},
            "breakout_trades": trade_stats(trades)}


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--market", required=True, choices=["jp", "us"])
    parser.add_argument("--skip-momentum", action="store_true")
    args = parser.parse_args()
    market = markets.get(args.market)
    cfg = load_thresholds(market.key)
    b = cfg["backtest"]
    now = dt.datetime.now(dt.timezone.utc)
    as_of = fetch.last_completed_session(market, now)
    split = pd.Timestamp(as_of) - pd.DateOffset(years=b["test_years"])
    start = pd.Timestamp(as_of) - pd.DateOffset(years=b["years"])
    name, state = health_states(market, cfg, as_of)
    known = state[state.index >= start]
    result = {
        "market": market.key, "as_of": as_of.isoformat(), "generated_at": now.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "index_name": name, "period": {"start": start.strftime("%Y-%m-%d"), "split": split.strftime("%Y-%m-%d")},
        "config": {"health": cfg["health"], "forward": cfg["forward"], "backtest": b},
        "days": {st: {"all": int((known == st).sum()), "test": int((known[known.index >= split] == st).sum())} for st in hl.STATES},
        "contrarian": run_contrarian(market, cfg, as_of, split, state),
        "momentum": None if args.skip_momentum else run_momentum(market, cfg, as_of, split, state),
    }
    path = DATA / f"{market.key}_health_study.json"
    path.write_text(json.dumps(result, ensure_ascii=False, allow_nan=False, separators=(",", ":")) + "\n", encoding="utf-8")
    print(f"[{market.key}・健康状態別] 完了: {path.name}（{path.stat().st_size // 1024} KB）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
