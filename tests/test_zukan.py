"""図鑑の実例づくり（screener/zukan.py）のテスト。"""
import numpy as np
import pandas as pd
import pytest

from screener import zukan as zk
from tests.helpers import cfg
from tests.test_patterns import bottoms_df


def series_df(close, spread=0.5, volume=1000.0):
    close = pd.Series(close, dtype=float, index=pd.bdate_range("2024-01-01", periods=len(close)))
    return pd.DataFrame({"open": close, "high": close + spread, "low": close - spread, "close": close, "volume": volume})


# ---------------------------------------------------------------- 結果の判定

def test_outcome_good_when_never_breaks_stop_and_ends_higher():
    df = series_df([100] + list(np.linspace(100, 110, 25)))
    r = zk.outcome(df, 0, zk.BUY, stop=95, horizon=20)
    assert r["result"] == "good" and r["days"] == 20 and r["ret"] > 0
    assert r["entry"] == pytest.approx(df["open"].iloc[1])


def test_outcome_bad_when_close_breaks_stop_and_reports_the_day():
    close = [100, 100, 99, 97, 94, 96] + [110] * 20
    r = zk.outcome(series_df(close), 0, zk.BUY, stop=95, horizon=20)
    assert r == {"result": "bad", "ret": -6.0, "days": 4, "entry": 100.0}  # 4営業日後の終値94で割った


def test_outcome_flat_and_missing_data():
    df = series_df([100] * 30)
    assert zk.outcome(df, 0, zk.BUY, stop=95)["result"] == "flat"  # 割らないが上がってもいない
    assert zk.outcome(df, 15, zk.BUY, stop=95) is None              # 20営業日後のデータがない


def test_outcome_none_when_entry_already_beyond_stop():
    close = [100, 94] + [110] * 25  # 翌日の始値94が、損切りの目安95より下
    assert zk.outcome(series_df(close), 0, zk.BUY, stop=95) is None


def test_outcome_for_sell_signal_is_mirrored():
    down = series_df([100] + list(np.linspace(100, 90, 25)))
    assert zk.outcome(down, 0, zk.SELL, stop=105)["result"] == "good"
    up = series_df([100, 101, 103, 106] + [107] * 22)
    assert zk.outcome(up, 0, zk.SELL, stop=105)["result"] == "bad"


def test_first_days_skips_repeats_within_gap():
    mask = np.zeros(30, dtype=bool)
    mask[[2, 3, 4, 8, 20]] = True
    assert zk._first_days(mask, gap=5) == [2, 20]  # 3・4は続き、8は前回（4）から5日以内


# ---------------------------------------------------------------- 形の検出から実例へ

def test_double_bottom_event_has_neckline_and_stop_at_bottom():
    df = bottoms_df({10: 95, 20: 96}, breakout_day=26)
    df["volume"] = 1000.0
    df.index = pd.bdate_range("2024-01-01", periods=len(df))
    events = zk.contrarian_events(df, cfg())
    [e] = events["double_bottom"]
    assert (e["i"], e["start"], e["end"], e["side"]) == (26, 10, 26, zk.BUY)
    assert e["stop"] == pytest.approx(95.0)
    assert e["hl"] == [{"y": 102.0, "label": "ネックライン", "tone": "neck"}]
    assert events["triple_bottom"] == []


def test_example_payload_lengths_and_positions_match():
    df = bottoms_df({10: 95, 20: 96}, breakout_day=26, length=60)
    df["volume"] = 1000.0
    df.index = pd.bdate_range("2024-01-01", periods=len(df))
    [e] = zk.contrarian_events(df, cfg())["double_bottom"]
    result = zk.outcome(df, e["i"], e["side"], e["stop"])
    p = zk.example_payload(df, e, result, "double_bottom", cfg(), 1, {"code": "0000", "name": "テスト"})
    n = len(p["t"])
    assert all(len(p[k]) == n for k in ("o", "h", "l", "c", "v"))
    assert p["t"][p["signal"]] == p["date"] == df.index[26].strftime("%Y-%m-%d")
    assert p["zone"] == [10, 26]  # 先頭の本数が足りないので、範囲は0本目から
    assert p["eval_i"] == p["signal"] + zk.HORIZON
    assert p["code"] == "0000" and p["main"] == [] and p["sub"] is None
    assert [p["t"][x] for x in p["points"]] == [df.index[10].strftime("%Y-%m-%d"), df.index[20].strftime("%Y-%m-%d")]


def test_window_is_capped():
    e = {"i": 500, "start": 300, "end": 500}
    lo, hi = zk.window_of(e, 1000)
    assert hi - lo + 1 == zk.MAX_BARS and hi == 500 + zk.PAD_AFTER


def test_overlays_have_one_value_per_bar():
    df = series_df(list(np.linspace(100, 80, 60)) + list(np.linspace(80, 100, 60)))
    for key in ("rsi", "macd", "stochastics", "adx", "atr", "obv", "parabolic", "ichimoku", "cond3", "cond4", "bounce"):
        o = zk.overlays(key, df, cfg(), 10, 109, 1)
        lines = o["main"] + (o["sub"]["series"] if o["sub"] else [])
        assert lines, key
        assert all(len(s["vals"]) == 100 for s in lines), key


def test_reference_rsi_signal_after_a_decline():
    close = list(np.linspace(100, 70, 40)) + list(np.linspace(70, 90, 30))
    events = zk.reference_events(series_df(close))
    assert events["rsi"], "下落のあとの反発で、RSI が30を上抜ける日がある"
    assert all(e["side"] == zk.BUY for e in events["rsi"])
    first = events["rsi"][0]["i"]
    assert 38 <= first <= 45


# ---------------------------------------------------------------- 選び方

def test_pick_examples_newest_first_distinct_stocks_not_by_return():
    cands = [
        {"code": "A", "date": "2025-01-10", "result": "good", "ret": 1.0},
        {"code": "A", "date": "2025-02-10", "result": "good", "ret": 2.0},
        {"code": "B", "date": "2024-05-01", "result": "good", "ret": 30.0},  # 成績はいちばん良いが古い
        {"code": "C", "date": "2025-01-20", "result": "good", "ret": 0.5},
        {"code": "D", "date": "2025-03-01", "result": "bad", "ret": -5.0},
    ]
    picked = zk.pick_examples(cands)
    # A(2/10) の次は C(1/20) だが21日しか離れていないので飛ばし、B(2024/5/1) を選ぶ
    assert [(c["code"], c["date"]) for c in picked["good"]] == [("A", "2025-02-10"), ("B", "2024-05-01")]
    assert [c["code"] for c in picked["bad"]] == ["D"]
    excluded = zk.pick_examples(cands, exclude=frozenset({"A:2025-02-10"}))
    assert [(c["code"], c["date"]) for c in excluded["good"]] == [("C", "2025-01-20"), ("B", "2024-05-01")]


def test_pick_examples_skips_unclear_shapes():
    cands = [{"code": "A", "date": "2025-02-01", "result": "good", "clear": False},
             {"code": "B", "date": "2025-01-01", "result": "good", "clear": True}]
    assert [c["code"] for c in zk.pick_examples(cands)["good"]] == ["B"]


def test_double_bottom_clear_flag_depends_on_depth_and_spacing():
    df = bottoms_df({10: 95, 20: 96}, breakout_day=26)
    df["volume"] = 1000.0
    df.index = pd.bdate_range("2024-01-01", periods=len(df))
    [e] = zk.contrarian_events(df, cfg())["double_bottom"]
    assert e["clear"] is True  # ネックライン102は底95から約7%上、底の間は10日
    shallow = bottoms_df({10: 98, 20: 98.5}, breakout_day=26)
    shallow["volume"] = 1000.0
    shallow.index = df.index
    assert all(not x["clear"] for x in zk.contrarian_events(shallow, cfg())["double_bottom"])
