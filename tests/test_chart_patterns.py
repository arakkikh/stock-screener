"""チャートパターンの自動検出（フェーズ10C, screener/chart_patterns.py）のテスト。

値動きは、決めた点を直線でつないだ作り物（高値・安値は終値の ±0.3）。
"""
import copy

import numpy as np
import pandas as pd
import pytest

from screener import chart_patterns as cp
from tests.helpers import cfg


def path(points, volume=None):
    """[(日, 値段), ...] を直線でつないだ株価データ。volume は {日: 出来高}（それ以外は1000）。"""
    days = np.arange(points[-1][0] + 1)
    close = np.interp(days, [p[0] for p in points], [p[1] for p in points])
    vol = np.full(len(days), 1000.0)
    for d, v in (volume or {}).items():
        vol[d] = v
    idx = pd.bdate_range("2020-01-01", periods=len(days))
    return pd.DataFrame({"open": close, "high": close + 0.3, "low": close - 0.3, "close": close, "volume": vol}, index=idx)


def mirror(df, level=250.0):
    """上下を反転した値動き（三尊・下抜けのテスト用）。"""
    out = df.copy()
    out["close"] = level - df["close"]
    out["open"] = level - df["open"]
    out["high"] = level - df["low"]
    out["low"] = level - df["high"]
    return out


INV_HS = [(0, 130), (20, 100), (30, 112), (45, 90), (60, 112), (75, 101), (85, 116), (100, 120)]


# ---------------------------------------------------------------- 逆三尊・三尊

def test_inverse_head_and_shoulders_completes_on_neckline_break():
    found = cp.head_shoulders(path(INV_HS), cfg())
    [e] = found["inverse_hs"]
    assert e["points"] == [20, 45, 75] and e["side"] == "buy"
    assert e["stop"] == pytest.approx(100.7)          # 右肩の安値
    neck = e["seg"][0]
    assert neck["a"][1] == pytest.approx(112.3) and neck["b"][1] == pytest.approx(112.3)
    assert 82 <= e["i"] <= 84                          # ネックライン（112.3）を終値で上抜けた日
    assert found["hs_top"] == []


def test_head_and_shoulders_top_is_the_mirror():
    found = cp.head_shoulders(mirror(path(INV_HS)), cfg())
    [e] = found["hs_top"]
    assert e["side"] == "sell" and e["points"] == [20, 45, 75]
    assert e["stop"] == pytest.approx(250 - 100.7)     # 右肩の高値
    assert found["inverse_hs"] == []


def test_no_inverse_hs_when_head_is_not_deeper_than_shoulders():
    flat = [(0, 130), (20, 100), (30, 112), (45, 99), (60, 112), (75, 101), (85, 116), (100, 120)]
    assert cp.head_shoulders(path(flat), cfg())["inverse_hs"] == []


def test_no_inverse_hs_without_neckline_break():
    stays = INV_HS[:-2] + [(85, 110), (100, 108)]
    assert cp.head_shoulders(path(stays), cfg())["inverse_hs"] == []


def test_no_inverse_hs_when_right_shoulder_breaks_before_neckline():
    broken = INV_HS[:-2] + [(80, 108), (85, 99), (95, 116), (100, 120)]
    assert cp.head_shoulders(path(broken), cfg())["inverse_hs"] == []


# ---------------------------------------------------------------- カップウィズハンドル

CUP = [(0, 60), (40, 100), (70, 76), (80, 75), (90, 76), (130, 100), (138, 93), (145, 98.5), (146, 103), (150, 105)]


def test_cup_with_handle_breaks_out_above_handle_high_with_volume():
    [e] = cp.cup_handle(path(CUP, volume={146: 3000}), cfg())
    assert e["i"] == 146 and e["start"] == 40
    assert e["stop"] == pytest.approx(92.7)            # ハンドルの安値
    assert e["hl"][0]["y"] == pytest.approx(100.3)     # ピボット（ハンドルの高値）
    assert e["points"] == [80]


def test_cup_with_handle_needs_breakout_volume():
    assert cp.cup_handle(path(CUP), cfg()) == []


def test_cup_with_handle_rejects_v_shaped_cup():
    v_cup = [(0, 60), (40, 100), (85, 75), (130, 100), (138, 93), (145, 98.5), (146, 103), (150, 105)]
    assert cp.cup_handle(path(v_cup, volume={146: 3000}), cfg()) == []


def test_cup_with_handle_rejects_handle_in_lower_half():
    deep = CUP[:6] + [(138, 85), (145, 98.5), (146, 103), (150, 105)]
    assert cp.cup_handle(path(deep, volume={146: 3000}), cfg()) == []


# ---------------------------------------------------------------- 三角保ち合い

ASC = [(0, 85), (10, 100), (20, 90), (30, 100), (40, 94), (50, 100), (60, 97), (66, 99), (70, 106), (75, 108)]


def test_ascending_triangle_breakout():
    found = cp.triangles(path(ASC), cfg())
    [e] = found["triangle_up"]
    assert e["info"]["type"] == "ascending" and e["side"] == "buy"
    assert 67 <= e["i"] <= 69 and e["start"] == 10
    assert found["triangle_down"] == []


def test_descending_triangle_breakdown_is_a_sell():
    found = cp.triangles(mirror(path(ASC), 200), cfg())
    [e] = found["triangle_down"]
    assert e["info"]["type"] == "descending" and e["side"] == "sell"


def test_no_triangle_when_lines_do_not_converge():
    channel = [(0, 85), (10, 100), (20, 90), (30, 100), (40, 90), (50, 100), (60, 90), (66, 95), (70, 106), (75, 108)]
    assert cp.triangles(path(channel), cfg())["triangle_up"] == []


# ---------------------------------------------------------------- フラッグ

FLAG = [(0, 80), (60, 100), (65, 100), (75, 125), (78, 121), (82, 123), (86, 120), (90, 124), (92, 128), (96, 130)]


def test_bull_flag_breakout_above_pole_top():
    vol = {d: 3000 for d in range(65, 76)}
    [e] = cp.flags(path(FLAG, volume=vol), cfg())
    assert e["i"] == 91 and e["start"] == 65
    assert e["stop"] == pytest.approx(119.7)
    assert e["hl"][0]["y"] == pytest.approx(125.3)


def test_flag_needs_quieter_volume_and_shallow_flag():
    assert cp.flags(path(FLAG), cfg()) == []  # 旗の間の出来高が旗ざおと同じ
    deep = FLAG[:4] + [(80, 108), (86, 112), (90, 124), (92, 128), (96, 130)]
    assert cp.flags(path(deep, volume={d: 3000 for d in range(65, 76)}), cfg()) == []


def test_flag_must_start_in_an_uptrend():
    crash = [(0, 160), (60, 100), (65, 100), (75, 125), (78, 121), (82, 123), (86, 120), (90, 124), (92, 128), (96, 130)]
    assert cp.flags(path(crash, volume={d: 3000 for d in range(65, 76)}), cfg()) == []  # 下落のあとの反発


# ---------------------------------------------------------------- ボックス

BOX = [(0, 105), (10, 110), (20, 100), (30, 110), (40, 100), (50, 110), (60, 101), (68, 108), (72, 115), (76, 116)]


def test_box_breakout_up_and_stop_at_middle():
    found = cp.boxes(path(BOX), cfg())
    [e] = found["box_up"]
    assert e["i"] == 70 and e["side"] == "buy"  # 終値 111.5 が上値 110.3 の +1%（111.4）を超えた日
    assert e["stop"] == pytest.approx((110.3 + 99.7) / 2)
    assert [h["y"] for h in e["hl"]] == pytest.approx([110.3, 99.7])
    assert found["box_down"] == []


def test_box_breakdown_is_a_sell():
    found = cp.boxes(mirror(path(BOX), 220), cfg())
    assert len(found["box_down"]) == 1 and found["box_up"] == []


def test_no_box_when_range_is_too_wide():
    wide = [(0, 105), (10, 125), (20, 100), (30, 125), (40, 100), (50, 125), (60, 101), (68, 120), (72, 130), (76, 131)]
    assert cp.boxes(path(wide), cfg())["box_up"] == []


# ---------------------------------------------------------------- ゴールデンクロス・デッドクロス

def test_golden_and_dead_cross():
    c = copy.deepcopy(cfg())
    c["chart_patterns"]["ma_cross"].update({"fast": 3, "slow": 6})
    df = path([(0, 100), (10, 90), (20, 110), (30, 95)])
    found = cp.ma_crosses(df, c)
    fast, slow = df["close"].rolling(3).mean(), df["close"].rolling(6).mean()
    [g] = found["golden_cross"]
    assert fast.iloc[g["i"]] > slow.iloc[g["i"]] and fast.iloc[g["i"] - 1] <= slow.iloc[g["i"] - 1]
    assert g["stop"] == pytest.approx(df["low"].iloc[max(0, g["i"] - 10) : g["i"] + 1].min())
    [d] = found["dead_cross"]
    assert d["i"] > g["i"] and d["side"] == "sell"


def test_us_uses_50_and_200_day_lines():
    assert cfg("us")["chart_patterns"]["ma_cross"]["fast"] == 50
    assert cfg("us")["chart_patterns"]["ma_cross"]["slow"] == 200
    assert cfg("jp")["chart_patterns"]["ma_cross"]["slow"] == 75


def test_flags_by_day_marks_signal_days():
    table = cp.flags_by_day(path(INV_HS), cfg())
    assert list(table.columns) == list(cp.LABELS)
    assert table["inverse_hs"].sum() == 1
