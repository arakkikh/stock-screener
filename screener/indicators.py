"""テクニカル指標の計算。市場に依存しない。

どの関数も、古い日付 → 新しい日付の順に並んだ pandas.Series を受け取り、
同じ長さの Series（または DataFrame）を返す。データが足りない日は NaN になる。
"""
from __future__ import annotations

import numpy as np
import pandas as pd


def sma(close: pd.Series, period: int) -> pd.Series:
    """単純移動平均。"""
    return close.rolling(period).mean()


def change_pct(close: pd.Series) -> pd.Series:
    """前日比（%）。"""
    return close.pct_change(fill_method=None) * 100


def deviation_pct(close: pd.Series, period: int) -> pd.Series:
    """移動平均線からの乖離率（%）。マイナスなら線より下。"""
    ma = sma(close, period)
    return (close - ma) / ma * 100


def bollinger(close: pd.Series, period: int, ddof: int = 0) -> pd.DataFrame:
    """ボリンジャーバンド。mid（中央線）と ±2σ・±3σ の線を返す。"""
    mid = sma(close, period)
    sd = close.rolling(period).std(ddof=ddof)
    return pd.DataFrame(
        {
            "mid": mid,
            "upper2": mid + 2 * sd,
            "lower2": mid - 2 * sd,
            "upper3": mid + 3 * sd,
            "lower3": mid - 3 * sd,
        }
    )


def _rci_window(values: np.ndarray) -> float:
    n = len(values)
    if np.isnan(values).any():
        return np.nan
    # 日付の順位: 最新が1位
    date_rank = np.arange(n, 0, -1)
    # 価格の順位: 高いほうが1位。同じ値は順位の平均を割り当てる
    higher = (values[None, :] > values[:, None]).sum(axis=1)
    same = (values[None, :] == values[:, None]).sum(axis=1)
    price_rank = 1 + higher + (same - 1) / 2
    d = ((date_rank - price_rank) ** 2).sum()
    return (1 - 6 * d / (n * (n**2 - 1))) * 100


def rci(close: pd.Series, period: int) -> pd.Series:
    """RCI（順位相関指数）。-100〜+100。上がり続けると+100、下がり続けると-100。"""
    return close.rolling(period).apply(_rci_window, raw=True)


def is_rising(series: pd.Series, lookback: int = 1) -> pd.Series:
    """lookback 日前より値が大きければ True（線が上向き）。"""
    return series > series.shift(lookback)


# ---------------------------------------------------------------- フェーズ10B: 図鑑の参考例に使う指標
# どれも一般的な定義にもとづく自前の実装。アプリの判定（候補・警戒）には使っていない。

def wilder(values: pd.Series, period: int) -> pd.Series:
    """ワイルダー氏の平滑化（RSI・ATR・ADX で使う平均）。

    最初の値は、そろった period 個の単純平均。以後は「前の値 ×(period−1)/period ＋ 今日の値 ÷ period」。
    途中に NaN がある場合は、NaN が終わったところから数え直す。
    """
    x = values.to_numpy(dtype=float)
    out = np.full(len(x), np.nan)
    run, prev = [], np.nan
    for i, v in enumerate(x):
        if np.isnan(v):
            run, prev = [], np.nan
            continue
        if np.isnan(prev):
            run.append(v)
            if len(run) == period:
                prev = float(np.mean(run))
                out[i] = prev
            continue
        prev = prev + (v - prev) / period
        out[i] = prev
    return pd.Series(out, index=values.index)


def ema(close: pd.Series, period: int) -> pd.Series:
    """指数平滑移動平均（EMA）。新しい日ほど重く数える。最初の日の値から始める。"""
    return close.ewm(span=period, adjust=False).mean()


def rsi(close: pd.Series, period: int = 14) -> pd.Series:
    """RSI（0〜100）。上げ幅と下げ幅をワイルダー氏の方法で平均する。"""
    delta = close.diff()
    gain = wilder(delta.clip(lower=0), period)
    loss = wilder((-delta).clip(lower=0), period)
    with np.errstate(divide="ignore", invalid="ignore"):
        value = 100 - 100 / (1 + gain / loss)
    return value.where(loss > 0, np.where(gain > 0, 100.0, 50.0)).where(gain.notna())


def macd(close: pd.Series, fast: int = 12, slow: int = 26, signal: int = 9) -> pd.DataFrame:
    """MACD。macd = 短期EMA − 長期EMA、signal = macd の EMA、hist = その差。"""
    line = ema(close, fast) - ema(close, slow)
    sig = ema(line, signal)
    return pd.DataFrame({"macd": line, "signal": sig, "hist": line - sig})


def stochastics(df: pd.DataFrame, period: int = 14, smooth: int = 3) -> pd.DataFrame:
    """スロー・ストキャスティクス。k = %K を smooth 日で平均したもの（Slow%K）、d = さらに平均（Slow%D）。"""
    lowest = df["low"].rolling(period).min()
    highest = df["high"].rolling(period).max()
    width = (highest - lowest).where(highest > lowest)
    fast_k = (df["close"] - lowest) / width * 100
    k = fast_k.rolling(smooth).mean()
    return pd.DataFrame({"k": k, "d": k.rolling(smooth).mean()})


def true_range(df: pd.DataFrame) -> pd.Series:
    """真の値幅: 高値−安値、|高値−前日終値|、|安値−前日終値| のうち最大。"""
    prev = df["close"].shift(1)
    parts = pd.concat([df["high"] - df["low"], (df["high"] - prev).abs(), (df["low"] - prev).abs()], axis=1)
    return parts.max(axis=1, skipna=True)


def atr(df: pd.DataFrame, period: int = 14) -> pd.Series:
    """ATR（真の値幅の平均）。"""
    return wilder(true_range(df), period)


def adx(df: pd.DataFrame, period: int = 14) -> pd.DataFrame:
    """DMI と ADX。plus = +DI、minus = −DI、adx = ADX（いずれも 0〜100）。"""
    up = df["high"].diff()
    down = -df["low"].diff()
    plus_dm = up.where((up > down) & (up > 0), 0.0).where(up.notna())
    minus_dm = down.where((down > up) & (down > 0), 0.0).where(down.notna())
    tr = true_range(df).where(up.notna())
    tr_avg = wilder(tr, period)
    plus = 100 * wilder(plus_dm, period) / tr_avg
    minus = 100 * wilder(minus_dm, period) / tr_avg
    total = (plus + minus).where(plus + minus > 0)
    dx = 100 * (plus - minus).abs() / total
    return pd.DataFrame({"plus": plus, "minus": minus, "adx": wilder(dx, period)})


def parabolic_sar(df: pd.DataFrame, step: float = 0.02, max_step: float = 0.2) -> pd.DataFrame:
    """パラボリック SAR。sar = 点の値段、up = 上昇側（点が株価の下）なら True。

    最初の2日の終値の向きで始め、株価が点に触れたら（上昇側なら安値が点以下）向きを入れ替える。
    """
    high, low, close = df["high"].to_numpy(float), df["low"].to_numpy(float), df["close"].to_numpy(float)
    n = len(df)
    sar = np.full(n, np.nan)
    up_side = np.zeros(n, dtype=bool)
    if n < 2:
        return pd.DataFrame({"sar": sar, "up": up_side}, index=df.index)
    up = close[1] >= close[0]
    af = step
    ep = max(high[0], high[1]) if up else min(low[0], low[1])
    point = min(low[0], low[1]) if up else max(high[0], high[1])
    sar[1], up_side[1] = point, up
    for i in range(2, n):
        point = point + af * (ep - point)
        if up:
            point = min(point, low[i - 1], low[i - 2])  # 前の2日の安値より上には置かない
            if low[i] <= point:
                up, point, ep, af = False, ep, low[i], step
            elif high[i] > ep:
                ep, af = high[i], min(af + step, max_step)
        else:
            point = max(point, high[i - 1], high[i - 2])
            if high[i] >= point:
                up, point, ep, af = True, ep, high[i], step
            elif low[i] < ep:
                ep, af = low[i], min(af + step, max_step)
        sar[i], up_side[i] = point, up
    return pd.DataFrame({"sar": sar, "up": up_side}, index=df.index)


def obv(df: pd.DataFrame) -> pd.Series:
    """OBV。終値が前日より高い日は出来高を足し、低い日は引いて積み上げる（最初の日は0）。"""
    direction = np.sign(df["close"].diff()).fillna(0)
    return (direction * df["volume"]).cumsum()


ICHIMOKU_SHIFT = 25  # 先行スパン・遅行スパンをずらす本数（「26日」を当日込みで数えたもの。数え方には諸説ある）


def ichimoku(df: pd.DataFrame, tenkan: int = 9, kijun: int = 26, senkou: int = 52) -> pd.DataFrame:
    """一目均衡表。その日の位置に描く値を返す（先行スパンは過去の値を先へずらしたもの）。

    tenkan = 転換線、kijun = 基準線、span_a / span_b = 先行スパン1・2（雲）、
    chikou = 遅行スパン（今日の位置には ICHIMOKU_SHIFT 本先の終値が来る。直近は NaN）
    """
    mid = lambda p: (df["high"].rolling(p).max() + df["low"].rolling(p).min()) / 2  # noqa: E731
    t, k = mid(tenkan), mid(kijun)
    return pd.DataFrame({
        "tenkan": t,
        "kijun": k,
        "span_a": ((t + k) / 2).shift(ICHIMOKU_SHIFT),
        "span_b": mid(senkou).shift(ICHIMOKU_SHIFT),
        "chikou": df["close"].shift(-ICHIMOKU_SHIFT),
    })
