import numpy as np
import pandas as pd
import pytest

from screener import indicators as ind


def s(values):
    return pd.Series(values, dtype=float)


def test_sma():
    result = ind.sma(s([1, 2, 3, 4, 5]), 3)
    assert np.isnan(result.iloc[1])
    assert result.iloc[2] == pytest.approx(2.0)
    assert result.iloc[4] == pytest.approx(4.0)


def test_change_pct():
    result = ind.change_pct(s([100, 97.5, 99.45]))
    assert np.isnan(result.iloc[0])
    assert result.iloc[1] == pytest.approx(-2.5)
    assert result.iloc[2] == pytest.approx(2.0)


def test_deviation_pct():
    # 3日平均 = (100+100+85)/3 = 95 → 乖離率 = (85-95)/95
    result = ind.deviation_pct(s([100, 100, 85]), 3)
    assert result.iloc[2] == pytest.approx(-10 / 95 * 100)


def test_bollinger_hand_calculated():
    # 平均3、標準偏差 √2（母標準偏差）
    bb = ind.bollinger(s([1, 2, 3, 4, 5]), 5, ddof=0).iloc[-1]
    sd = 2**0.5
    assert bb["mid"] == pytest.approx(3.0)
    assert bb["lower2"] == pytest.approx(3 - 2 * sd)
    assert bb["upper2"] == pytest.approx(3 + 2 * sd)
    assert bb["lower3"] == pytest.approx(3 - 3 * sd)
    assert bb["upper3"] == pytest.approx(3 + 3 * sd)


def test_bollinger_ddof_changes_width():
    close = s([1, 2, 3, 4, 5])
    narrow = ind.bollinger(close, 5, ddof=0).iloc[-1]
    wide = ind.bollinger(close, 5, ddof=1).iloc[-1]
    assert wide["upper2"] > narrow["upper2"]


def test_rci_rising_is_plus_100():
    assert ind.rci(s(range(1, 10)), 9).iloc[-1] == pytest.approx(100.0)


def test_rci_falling_is_minus_100():
    assert ind.rci(s(range(9, 0, -1)), 9).iloc[-1] == pytest.approx(-100.0)


def test_rci_hand_calculated():
    # 日付順位 3,2,1 / 価格順位 3,1,2 → d = 0+1+1 = 2 → (1 - 12/24) * 100 = 50
    assert ind.rci(s([10, 12, 11]), 3).iloc[-1] == pytest.approx(50.0)


def test_rci_ties_use_average_rank():
    # 全部同じ値 → 価格順位はすべて2 → d = 1+0+1 = 2 → 50
    assert ind.rci(s([5, 5, 5]), 3).iloc[-1] == pytest.approx(50.0)


def test_rci_needs_full_window():
    result = ind.rci(s([1, 2, 3, 4]), 3)
    assert np.isnan(result.iloc[1])
    assert not np.isnan(result.iloc[2])


def test_rci_stays_in_range():
    rng = np.random.default_rng(0)
    result = ind.rci(s(rng.normal(100, 5, 200)), 9).dropna()
    assert result.between(-100, 100).all()


def test_is_rising():
    result = ind.is_rising(s([1, 2, 2, 1]))
    assert list(result) == [False, True, False, False]


# ---------------------------------------------------------------- フェーズ10B: 参考例の指標

def ohlc(close, spread=1.0, volume=100):
    close = s(close)
    return pd.DataFrame({"open": close, "high": close + spread, "low": close - spread, "close": close, "volume": float(volume)})


def test_wilder_starts_with_simple_average_then_smooths():
    out = ind.wilder(s([np.nan, 1, 2, 3, 7]), 3)
    assert np.isnan(out.iloc[2])
    assert out.iloc[3] == pytest.approx(2.0)          # (1+2+3)/3
    assert out.iloc[4] == pytest.approx(2 + (7 - 2) / 3)


def test_rsi_hand_calculated_and_extremes():
    # 変化: +1, +1, −1 → 上げの平均 2/3、下げの平均 1/3 → RS=2 → RSI = 100 − 100/3
    assert ind.rsi(s([10, 11, 12, 11]), 3).iloc[-1] == pytest.approx(100 - 100 / 3)
    assert ind.rsi(s(range(20)), 14).iloc[-1] == pytest.approx(100.0)  # 上がり続ける
    assert ind.rsi(s(range(20, 0, -1)), 14).iloc[-1] == pytest.approx(0.0)  # 下がり続ける
    assert np.isnan(ind.rsi(s(range(20)), 14).iloc[13])  # 14日分の変化がそろうまでは出ない


def test_ema_and_macd():
    e = ind.ema(s([10, 20]), 3)  # 係数 2/(3+1)=0.5 → 10 → 15
    assert e.iloc[1] == pytest.approx(15.0)
    m = ind.macd(s([100.0] * 40 + [110.0] * 5))
    assert m["macd"].iloc[39] == pytest.approx(0.0)
    assert m["macd"].iloc[-1] > m["signal"].iloc[-1] > 0     # 上がり始めると MACD がシグナルより上
    assert m["hist"].iloc[-1] == pytest.approx(m["macd"].iloc[-1] - m["signal"].iloc[-1])


def test_stochastics_position_in_range():
    df = ohlc([10, 11, 12, 13, 14, 15], spread=0)
    st = ind.stochastics(df, period=3, smooth=1)
    assert st["k"].iloc[-1] == pytest.approx(100.0)  # 終値が3日の高値と同じ
    df2 = ohlc([15, 14, 13, 12], spread=0)
    assert ind.stochastics(df2, period=3, smooth=1)["k"].iloc[-1] == pytest.approx(0.0)


def test_true_range_includes_gap_and_atr():
    df = pd.DataFrame({"open": [10, 15], "high": [11, 16], "low": [9, 14], "close": [10, 15], "volume": [1, 1]}, dtype=float)
    assert ind.true_range(df).iloc[1] == pytest.approx(6.0)  # 前日終値10 → 当日高値16
    flat = ohlc([10] * 20, spread=1)
    assert ind.atr(flat, 14).iloc[-1] == pytest.approx(2.0)


def test_adx_rises_in_steady_uptrend():
    d = ind.adx(ohlc(np.arange(100, 160, 1.0), spread=0.5), 14)
    assert d["plus"].iloc[-1] > d["minus"].iloc[-1]
    assert d["minus"].iloc[-1] == pytest.approx(0.0)
    assert d["adx"].iloc[-1] > 90


def test_parabolic_flips_when_price_touches_the_point():
    up = list(np.arange(100, 120, 1.0))
    down = list(np.arange(119, 100, -2.0))
    p = ind.parabolic_sar(ohlc(up + down, spread=0.5))
    assert bool(p["up"].iloc[15]) is True and p["sar"].iloc[15] < up[15]
    assert bool(p["up"].iloc[-1]) is False and p["sar"].iloc[-1] > down[-1]
    flip = int(np.argmax(~p["up"].to_numpy()[2:])) + 2
    assert flip >= len(up)  # 下げ始めてから入れ替わる


def test_obv_adds_and_subtracts_volume():
    df = pd.DataFrame({"close": [10, 11, 11, 9], "volume": [5, 10, 20, 7]}, dtype=float)
    assert list(ind.obv(df)) == [0, 10, 10, 3]


def test_ichimoku_lines_and_shift():
    df = ohlc(np.arange(1, 81, 1.0), spread=0)
    ic = ind.ichimoku(df)
    assert ic["tenkan"].iloc[8] == pytest.approx((9 + 1) / 2)       # 9日の高値9・安値1の中間
    assert ic["kijun"].iloc[25] == pytest.approx((26 + 1) / 2)
    # 先行スパン1は、ICHIMOKU_SHIFT 本前の (転換線+基準線)/2
    i = 60
    assert ic["span_a"].iloc[i] == pytest.approx((ic["tenkan"].iloc[i - 25] + ic["kijun"].iloc[i - 25]) / 2)
    assert ic["chikou"].iloc[0] == pytest.approx(26.0)
    assert np.isnan(ic["chikou"].iloc[-1])
