"""市場の健康状態（ディストリビューションデー／フォロースルーデー）のテスト。"""
import copy

import numpy as np
import pandas as pd
import pytest

from screener import health as hl
from tests.helpers import cfg


def small_cfg(**change):
    c = copy.deepcopy(cfg())
    c["health"].update({"dd_drop_pct": 0.2, "dd_expire_days": 25, "dd_expire_gain_pct": 5, "pressure_dd": 2,
                        "correction_dd": 3, "correction_dd_drawdown_pct": 0.5, "correction_drawdown_pct": 7,
                        "ftd_min_day": 4, "ftd_gain_pct": 1.25,
                        "ftd_resets_dd": True, **change})
    return c


def bars(closes, volumes, lows=None):
    idx = pd.bdate_range("2026-01-05", periods=len(closes))
    closes = np.asarray(closes, float)
    lows = closes * 0.999 if lows is None else np.asarray(lows, float)
    return pd.DataFrame({"open": closes, "high": closes * 1.001, "low": lows, "close": closes,
                         "volume": np.asarray(volumes, float)}, index=idx)


def test_distribution_day_needs_drop_and_higher_volume():
    t = hl.compute(bars([100, 99.8, 99.6, 99.7], [10, 11, 10, 12]), small_cfg())
    assert list(t["dd"]) == [False, True, False, False]   # −0.2%ちょうど＋出来高増 / 出来高減 / 上昇
    assert list(t["dd_active"]) == [0, 1, 1, 1]


def test_distribution_day_expires_after_days_or_rally():
    c = small_cfg(dd_expire_days=3, pressure_dd=9, correction_dd=9)
    t = hl.compute(bars([100, 99, 99.1, 99.2, 99.3, 99.4], [10, 20, 10, 10, 10, 10]), c)
    assert list(t["dd_active"]) == [0, 1, 1, 1, 0, 0]       # 3営業日で消える
    t = hl.compute(bars([100, 99, 102, 104, 104.0], [10, 20, 10, 10, 10]), small_cfg(pressure_dd=9, correction_dd=9))
    assert list(t["dd_active"]) == [0, 1, 1, 0, 0]          # 99 の +5%（103.95）を超えたら消える


def test_uptrend_pressure_and_correction_by_dd_count():
    closes = [100, 99.7, 99.8, 99.5, 99.6, 99.3]
    vols = [10, 20, 10, 20, 10, 20]
    t = hl.compute(bars(closes, vols), small_cfg())
    assert list(t["state"]) == ["uptrend", "uptrend", "uptrend", "pressure", "pressure", "correction"]
    # DD の数が足りても、最高値からの下落が小さければ調整にはしない（「圧力」のまま）
    t = hl.compute(bars(closes, vols), small_cfg(correction_dd_drawdown_pct=1))
    assert list(t["state"])[-1] == "pressure"


def test_correction_by_drawdown_from_peak():
    t = hl.compute(bars([100, 110, 105, 102.3], [10, 9, 8, 7]), small_cfg())
    assert list(t["state"])[-1] == "correction"              # 110 から −7%
    assert t["drawdown"].iloc[-2] == pytest.approx((105 / 110 - 1) * 100)


def correction_then(closes_after, vols_after, lows_after=None):
    """最初の4日で −7% 以上下げて調整に入り、そのあとを続ける。"""
    closes = [100, 96, 94, 92] + closes_after
    vols = [10, 9, 8, 7] + vols_after
    lows = None if lows_after is None else [99.9, 95.9, 93.9, 91.9] + lows_after
    return hl.compute(bars(closes, vols, lows), small_cfg())


def test_rally_attempt_counts_days_and_follow_through_on_day_4_or_later():
    # 92 で調整 → 93 で反発1日目 → … → 4日目に +1.25%以上・出来高増で FTD
    t = correction_then([93, 93.2, 93.4, 94.7], [7, 6, 6, 8])
    assert list(t["state"])[3:] == ["correction", "rally", "rally", "rally", "uptrend"]
    assert list(t["rally_day"])[3:7] == [0, 1, 2, 3]
    assert bool(t["ftd"].iloc[-1]) and t["last_ftd"].iloc[-1] == t.index[-1].strftime("%Y-%m-%d")


def test_big_gain_before_day_4_is_not_a_follow_through():
    t = correction_then([93, 95, 97], [7, 9, 10])          # 2日目・3日目の大幅高は FTD ではない
    assert list(t["state"])[-1] == "rally" and not t["ftd"].any()


def test_follow_through_needs_higher_volume():
    t = correction_then([93, 93.2, 93.4, 94.7], [7, 6, 9, 8])  # 4日目の出来高が前日より少ない
    assert list(t["state"])[-1] == "rally" and not t["ftd"].any()


def test_undercutting_the_low_restarts_the_count():
    closes = [93, 93.2, 91.5, 92, 92.3, 92.4, 93.8]
    lows = [92.9, 93.1, 91.0, 91.9, 92.2, 92.3, 93.7]
    t = correction_then(closes, [7, 6, 6, 6, 6, 6, 8], lows)
    assert list(t["state"])[4:] == ["rally", "rally", "correction", "rally", "rally", "rally", "uptrend"]
    assert list(t["rally_day"])[4:10] == [1, 2, 0, 1, 2, 3]


def test_failed_follow_through_when_the_low_is_undercut_again():
    closes = [93, 93.2, 93.4, 94.7, 93.0, 91.0]
    lows = [92.9, 93.1, 93.3, 94.6, 92.9, 90.9]          # FTD のあと、調整の安値（91.9）を割る
    t = correction_then(closes, [7, 6, 6, 8, 7, 7], lows)
    assert list(t["state"])[-2:] == ["uptrend", "correction"]


def test_starts_when_volume_becomes_available():
    df = bars([100, 101, 102, 103, 104], [0, 0, 10, 11, 12])
    t = hl.compute(df, small_cfg())
    assert t.index[0] == df.index[2] and len(t) == 3
    assert hl.compute(bars([100, 101], [0, 0]), small_cfg()).empty


def test_latest_and_history_payload():
    t = correction_then([93, 93.2, 93.4, 94.7], [7, 6, 6, 8])
    last = hl.latest(t, "n225", "日経平均", "")
    assert (last["state"], last["prev_state"], last["ftd_today"], last["since"]) == ("uptrend", "rally", True, last["date"])
    h = hl.history(t)
    assert h["s"] == "uuucrrru" and h["ftd"] == [7] and len(h["t"]) == len(h["c"]) == 8
    assert hl.by_date(t)[h["t"][4]] == "rally"
