"""チャートパターンの自動検出（フェーズ10C）。市場に依存しない。

df は open / high / low / close / volume の列を持ち、古い日付 → 新しい日付の順に並んでいること。
cfg は screener.config.load_thresholds() の戻り値（cfg["chart_patterns"] を使う。値はすべて仮置き）。

どの関数も、形が完成した日（サインとして使える日）ごとに、次の辞書の一覧を返す（行番号は 0 始まり）:
  i      … サインの日。形を作る山・谷が確定してから（swing_window 日たってから）にする
  side   … "buy"（上がりやすい形）/ "sell"（下がりやすい形）
  stop   … 損切りの目安の値段（形が崩れたとみなす値段）
  start / end … 形の範囲（チャートで色を付ける）
  hl     … 水平線 [{y, label, tone}]、seg … 斜めの線 [{a: [行, 値段], b: [行, 値段], label, tone}]
  points … 形を作る底（天井）の日、point_label … その呼び方
  info   … 形ごとの補足（三角保ち合いの種類など）
候補の判定（エントリー候補）には使っていない。
"""
from __future__ import annotations

from typing import Dict, List

import numpy as np
import pandas as pd

from . import indicators as ind
from . import patterns as pat

BUY, SELL = "buy", "sell"


def _ev(i, side, stop, start, end, hl=None, seg=None, points=None, point_label=None, info=None) -> dict:
    return {
        "i": int(i), "side": side, "stop": float(stop), "start": int(start), "end": int(end),
        "hl": hl or [], "seg": seg or [], "points": [int(p) for p in (points or [])],
        "point_label": point_label, "info": info or {}, "clear": True,
    }


def _arrays(df: pd.DataFrame):
    return (df["high"].to_numpy(float), df["low"].to_numpy(float), df["close"].to_numpy(float),
            df["volume"].to_numpy(float) if "volume" in df else np.ones(len(df)))


# ---------------------------------------------------------------- 逆三尊・三尊

def _head_shoulders(low, high, close, is_low, c: dict, w: int) -> list:
    """逆三尊を探す。三尊は符号を反転した値（low=−高値, high=−安値, close=−終値）を渡して同じ処理で探す。"""
    n = len(low)
    lows = np.flatnonzero(is_low)
    found = []
    for k in range(len(lows) - 2):
        a, b, r = int(lows[k]), int(lows[k + 1]), int(lows[k + 2])
        span = r - a
        if span < c["min_span_days"] or span > c["max_span_days"]:
            continue
        la, lb, lr = low[a], low[b], low[r]
        scale = abs(lb)
        # 頭は両肩より深い（三尊では反転しているので、値が小さい＝高い）
        if not (lb < la - abs(la) * c["head_margin_pct"] / 100 and lb < lr - abs(lr) * c["head_margin_pct"] / 100):
            continue
        if abs(la - lr) / min(abs(la), abs(lr)) > c["shoulder_diff_pct"] / 100:
            continue
        p1 = a + int(np.argmax(high[a : b + 1]))
        p2 = b + int(np.argmax(high[b : r + 1]))
        n1, n2 = high[p1], high[p2]
        if p2 == p1 or abs(n1 - n2) / min(abs(n1), abs(n2)) > c["neck_diff_pct"] / 100:
            continue
        slope = (n2 - n1) / (p2 - p1)
        neck = lambda t: n1 + slope * (t - p1)  # noqa: E731
        if (neck(b) - lb) / scale < c["min_depth_pct"] / 100:
            continue
        if a == 0 or high[max(0, a - span) : a].max() <= neck(a):
            continue  # 左肩の前に、ネックラインより高いところからの下落がない（底の形ではない）
        breakout = None
        for t in range(r + 1, min(n, r + 1 + c["max_breakout_days"])):
            if low[t] < lr:
                break  # 右肩を割った
            if close[t] > neck(t):
                breakout = t
                break
        if breakout is None:
            continue
        i = max(breakout, r + w)
        if i >= n:
            continue
        found.append({"a": a, "b": b, "r": r, "p1": p1, "p2": p2, "n1": float(n1), "n2": float(n2),
                      "breakout": breakout, "i": i, "stop": float(lr)})
    return found


def head_shoulders(df: pd.DataFrame, cfg: dict) -> Dict[str, List[dict]]:
    """逆三尊（inverse_hs, 買い）と三尊（hs_top, 売り）。ネックラインを終値で抜けた日に完成。"""
    c = cfg["chart_patterns"]["head_shoulders"]
    w = cfg["chart_patterns"]["swing_window"]
    high, low, close, _ = _arrays(df)
    out = {"inverse_hs": [], "hs_top": []}
    for key, side, sign, is_ext in (
        ("inverse_hs", BUY, 1, pat.swing_lows(df["low"], w).to_numpy()),
        ("hs_top", SELL, -1, pat.swing_highs(df["high"], w).to_numpy()),
    ):
        lo, hi, cl = (low, high, close) if sign == 1 else (-high, -low, -close)
        for e in _head_shoulders(lo, hi, cl, is_ext, c, w):
            n1, n2 = sign * e["n1"], sign * e["n2"]
            slope = (n2 - n1) / (e["p2"] - e["p1"])
            neck_end = n1 + slope * (e["breakout"] - e["p1"])
            out[key].append(_ev(
                e["i"], side, sign * e["stop"], e["a"], e["breakout"],
                seg=[{"a": [e["p1"], n1], "b": [e["breakout"], neck_end], "label": "ネックライン", "tone": "neck"}],
                points=[e["a"], e["b"], e["r"]], point_label=["左肩", "頭", "右肩"],
            ))
    return out


# ---------------------------------------------------------------- カップウィズハンドル

def cup_handle(df: pd.DataFrame, cfg: dict) -> List[dict]:
    """カップウィズハンドル。ハンドルの高値（ピボット）を、出来高を伴って終値で上抜けた日に完成。"""
    c = cfg["chart_patterns"]["cup_handle"]
    w = cfg["chart_patterns"]["swing_window"]
    high, low, close, volume = _arrays(df)
    n = len(df)
    avg_vol = pd.Series(volume).rolling(50).mean().shift(1).to_numpy()
    peaks = np.flatnonzero(pat.swing_highs(df["high"], w).to_numpy())
    found, used_until = [], -1
    for R in peaks:
        R = int(R)
        if R <= used_until:
            continue
        hit = None
        for L in peaks[peaks < R][::-1]:
            L = int(L)
            span = R - L
            if span < c["min_cup_days"]:
                continue
            if span > c["max_cup_days"]:
                break
            hL, hR = high[L], high[R]
            if abs(hR / hL - 1) > c["rim_diff_pct"] / 100:
                continue
            rim = max(hL, hR)
            if high[L + 1 : R].max() > rim * 1.01:
                continue  # カップの途中で縁より上に出ている
            B = L + int(np.argmin(low[L : R + 1]))
            bottom = low[B]
            depth = (hL - bottom) / hL * 100
            if not c["min_depth_pct"] <= depth <= c["max_depth_pct"]:
                continue
            if not L + 0.2 * span <= B <= L + 0.8 * span:
                continue  # 底が片側に寄っている
            near_bottom = (close[L : R + 1] <= bottom + (hL - bottom) * c["bottom_band_pct"] / 100).sum()
            if near_bottom < span * c["min_bottom_share_pct"] / 100:
                continue  # 底の近くにいる日が少ない＝V字（丸い底になっていない）
            prior = low[max(0, L - 120) : L + 1].min()
            if hL / prior - 1 < c["prior_gain_pct"] / 100:
                continue  # その前に上昇していない
            pivot, mid = hR, bottom + (hL - bottom) / 2
            for t in range(R + 1 + c["min_handle_days"], min(n, R + 2 + c["max_handle_days"])):
                handle_low = low[R + 1 : t].min()
                if handle_low < mid or (pivot - handle_low) / pivot * 100 > c["max_handle_depth_pct"]:
                    break  # ハンドルが深すぎる
                if high[R + 1 : t].max() > pivot:
                    break  # ハンドルの途中でピボットを超えた（終値では抜けていない）
                if close[t] > pivot:
                    ratio = volume[t] / avg_vol[t] if avg_vol[t] and np.isfinite(avg_vol[t]) else 0
                    if ratio >= c["breakout_volume_ratio"]:
                        hit = (L, B, t, float(handle_low), float(ratio))
                    break
            if hit:
                break
        if hit:
            L, B, t, handle_low, ratio = hit
            i = max(t, R + w)
            if i < n:
                found.append(_ev(i, BUY, handle_low, L, t,
                                 hl=[{"y": float(high[R]), "label": "ピボット（ハンドルの高値）", "tone": "pivot"}],
                                 points=[B], point_label="カップの底", info={"volume_ratio": round(ratio, 2)}))
                used_until = t
    return found


# ---------------------------------------------------------------- 三角保ち合い

def _fit(x: np.ndarray, y: np.ndarray):
    slope, icpt = np.polyfit(x.astype(float), y, 1)
    return float(slope), float(icpt)


def triangles(df: pd.DataFrame, cfg: dict) -> Dict[str, List[dict]]:
    """三角保ち合いからの上抜け（triangle_up, 買い）・割れ（triangle_down, 売り）。

    直近の山と谷（合わせて5〜6個、交互に並ぶもの）にそれぞれ線を引き、線が近づいていて、
    上値が水平で下値が切り上がる（上昇三角形）／下値が水平で上値が切り下がる（下降三角形）／
    上値が切り下がり下値が切り上がる（対称三角形）のどれかで、その間の終値が線の内側にあるもの。
    """
    c = cfg["chart_patterns"]["triangle"]
    w = cfg["chart_patterns"]["swing_window"]
    high, low, close, _ = _arrays(df)
    n = len(df)
    peaks = np.flatnonzero(pat.swing_highs(df["high"], w).to_numpy())
    troughs = np.flatnonzero(pat.swing_lows(df["low"], w).to_numpy())
    bp, tol, flat = c["breakout_pct"] / 100, c["fit_tolerance_pct"] / 100, c["flat_slope_pct"]
    hi10 = pd.Series(close).rolling(10).max().shift(1).to_numpy()
    lo10 = pd.Series(close).rolling(10).min().shift(1).to_numpy()
    out = {"triangle_up": [], "triangle_down": []}
    used = set()
    for t in range(w + 2, n):
        if not (close[t] > hi10[t] or close[t] < lo10[t]):
            continue  # 10日の高値・安値を抜けていない日は、抜けた日ではない
        H = peaks[peaks <= t - 1 - w][-3:]
        Lw = troughs[troughs <= t - 1 - w][-3:]
        if len(H) < 2 or len(Lw) < 2:
            continue
        for nh, nl in ((3, 3), (3, 2), (2, 3)):
            h, l = H[-nh:], Lw[-nl:]
            if len(h) < nh or len(l) < nl:
                continue
            first = int(min(h[0], l[0]))
            # 山と谷が交互に並んでいること（片側だけが続くのは、保ち合いではなくトレンドの途中）
            order = [kind for _, kind in sorted([(x, "h") for x in h] + [(x, "l") for x in l])]
            if any(a == b for a, b in zip(order, order[1:])):
                continue
            # 最初の点が、保ち合いの中でいちばん高い山（いちばん安い谷）であること
            last = int(max(h[-1], l[-1])) + 1
            if (order[0] == "h" and high[first] < high[first:last].max()) or (order[0] == "l" and low[first] > low[first:last].min()):
                continue
            if not c["min_days"] <= t - first <= c["max_days"]:
                continue
            su, iu = _fit(h, high[h])
            sl, il = _fit(l, low[l])
            up = lambda x: su * x + iu  # noqa: E731
            dn = lambda x: sl * x + il  # noqa: E731
            if np.max(np.abs(high[h] - up(h)) / up(h)) > tol or np.max(np.abs(low[l] - dn(l)) / dn(l)) > tol:
                continue
            width_first, width_now = up(first) - dn(first), up(t) - dn(t)
            if not (width_now > 0 and width_first > width_now * 1.3):
                continue  # 線が近づいていない
            ref = close[t - 1]
            pu, pl = su / ref * 100, sl / ref * 100  # 1日あたりの傾き（%）
            if abs(pu) <= flat and pl > flat:
                kind = "ascending"
            elif abs(pl) <= flat and pu < -flat:
                kind = "descending"
            elif pu < -flat and pl > flat:
                kind = "symmetric"
            else:
                continue
            xs = np.arange(first, t)
            if (close[first:t] > up(xs) * (1 + bp)).any() or (close[first:t] < dn(xs) * (1 - bp)).any():
                continue  # 途中ですでに抜けている
            if close[t] > up(t) * (1 + bp):
                key, side, stop = "triangle_up", BUY, float(low[l[-1]])
            elif close[t] < dn(t) * (1 - bp):
                key, side, stop = "triangle_down", SELL, float(high[h[-1]])
            else:
                continue
            if first in used:
                break
            used.add(first)
            out[key].append(_ev(
                t, side, stop, first, t,
                seg=[{"a": [int(h[0]), up(h[0])], "b": [t, up(t)], "label": "上値の線", "tone": "neck" if side == BUY else "plain"},
                     {"a": [int(l[0]), dn(l[0])], "b": [t, dn(t)], "label": "下値の線", "tone": "plain" if side == BUY else "neck"}],
                info={"type": kind},
            ))
            break
    return out


# ---------------------------------------------------------------- フラッグ

def flags(df: pd.DataFrame, cfg: dict) -> List[dict]:
    """上昇のフラッグ。急な上昇（旗ざお）のあと、浅い押しのもみ合い（旗）を経て、旗ざおの頂点を終値で上抜けた日。"""
    c = cfg["chart_patterns"]["flag"]
    w = cfg["chart_patterns"]["swing_window"]
    high, low, close, volume = _arrays(df)
    n = len(df)
    peaks = np.flatnonzero(pat.swing_highs(df["high"], w).to_numpy())
    trend = ind.sma(df["close"], c["trend_ma"]).to_numpy()
    found = []
    for P in peaks:
        P = int(P)
        lo = max(0, P - c["max_pole_days"])
        seg_low = low[lo : P + 1]
        start = lo + len(seg_low) - 1 - int(np.argmin(seg_low[::-1]))  # 同じ安値が続くときは最後の日
        if P - start < 2:
            continue
        if not close[start] > trend[start]:
            continue  # 旗ざおの始まりが上昇の途中ではない（急落からの反発などはフラッグとみなさない）
        top = high[P]
        if high[lo:P].max() >= top:
            continue  # 旗ざおの頂点ではない（直前にもっと高い日がある）
        height = top - low[start]
        if top / low[start] - 1 < c["min_pole_gain_pct"] / 100:
            continue
        for t in range(P + 1 + c["min_flag_days"], min(n, P + 2 + c["max_flag_days"])):
            flag_low = low[P + 1 : t].min()
            if top - flag_low > height * c["max_retrace_pct"] / 100:
                break  # 押しが深すぎる
            if high[P + 1 : t].max() > top:
                break
            if close[t] > top:
                if c["require_volume_dry"] and not volume[P + 1 : t].mean() < volume[start : P + 1].mean():
                    break
                i = max(t, P + w)
                if i < n:
                    found.append(_ev(i, BUY, float(flag_low), start, t,
                                     hl=[{"y": float(top), "label": "旗の高値（旗ざおの頂点）", "tone": "pivot"}],
                                     seg=[{"a": [start, float(low[start])], "b": [P, float(top)], "label": "旗ざお", "tone": "plain"}]))
                break
    return found


# ---------------------------------------------------------------- ボックス

def boxes(df: pd.DataFrame, cfg: dict) -> Dict[str, List[dict]]:
    """ボックス（レンジ）からの上抜け（box_up, 買い）・割れ（box_down, 売り）。

    上値と下値の差が max_range_pct 以内のもみ合いが min_days 以上続き、上値・下値にそれぞれ min_touches 回以上当たったあと、
    終値で上値（下値）を breakout_pct 以上抜けた日。損切りの目安はボックスの真ん中。
    """
    c = cfg["chart_patterns"]["box"]
    w = cfg["chart_patterns"]["swing_window"]
    high, low, close, _ = _arrays(df)
    n = len(df)
    is_peak = pat.swing_highs(df["high"], w).to_numpy()
    is_trough = pat.swing_lows(df["low"], w).to_numpy()
    bp, tol, mn, mx = c["breakout_pct"] / 100, c["touch_tolerance_pct"] / 100, c["min_days"], c["max_days"]
    out = {"box_up": [], "box_down": []}
    last = -10**9
    for t in range(mn + 1, n):
        if t - last < mn:
            continue
        top0, bot0 = high[t - mn : t].max(), low[t - mn : t].min()
        up = close[t] > top0 * (1 + bp)
        down = close[t] < bot0 * (1 - bp)
        if not (up or down) or top0 / bot0 - 1 > c["max_range_pct"] / 100:
            continue
        D = mn  # 条件を満たす範囲で、できるだけ長いボックスにする
        for d in range(mn + 1, min(mx, t) + 1):
            top, bot = high[t - d : t].max(), low[t - d : t].min()
            if top / bot - 1 > c["max_range_pct"] / 100 or (up and close[t] <= top * (1 + bp)) or (down and close[t] >= bot * (1 - bp)):
                break
            D = d
        s = t - D
        top, bot = high[s:t].max(), low[s:t].min()
        # 山・谷が確定している（t の前日から w 日以上前）ものだけで、当たった回数を数える
        pk = [p for p in np.flatnonzero(is_peak[s : t - w]) + s]
        tr = [p for p in np.flatnonzero(is_trough[s : t - w]) + s]
        touch_top = sum(1 for p in pk if high[p] >= top * (1 - tol))
        touch_bot = sum(1 for p in tr if low[p] <= bot * (1 + tol))
        if touch_top < c["min_touches"] or touch_bot < c["min_touches"]:
            continue
        key, side = ("box_up", BUY) if up else ("box_down", SELL)
        out[key].append(_ev(t, side, float((top + bot) / 2), s, t,
                            hl=[{"y": float(top), "label": "上値", "tone": "neck" if up else "plain"},
                                {"y": float(bot), "label": "下値", "tone": "plain" if up else "neck"}],
                            info={"days": int(D), "range_pct": round(float(top / bot - 1) * 100, 1)}))
        last = t
    return out


# ---------------------------------------------------------------- ゴールデンクロス・デッドクロス

def ma_crosses(df: pd.DataFrame, cfg: dict) -> Dict[str, List[dict]]:
    """短い移動平均線が長い線を上に抜けた日（golden_cross, 買い）・下に抜けた日（dead_cross, 売り）。"""
    c = cfg["chart_patterns"]["ma_cross"]
    close = df["close"]
    fast, slow = ind.sma(close, c["fast"]), ind.sma(close, c["slow"])
    diff = (fast - slow).to_numpy()
    prev = np.r_[np.nan, diff[:-1]]
    high, low = df["high"].to_numpy(float), df["low"].to_numpy(float)
    back = c["stop_lookback_days"]
    out = {"golden_cross": [], "dead_cross": []}
    for t in np.flatnonzero((diff > 0) & (prev <= 0)):
        out["golden_cross"].append(_ev(t, BUY, low[max(0, t - back) : t + 1].min(), t, t))
    for t in np.flatnonzero((diff < 0) & (prev >= 0)):
        out["dead_cross"].append(_ev(t, SELL, high[max(0, t - back) : t + 1].max(), t, t))
    return out


# ---------------------------------------------------------------- まとめ

# サインの名前 → 画面に出す名前
LABELS = {
    "inverse_hs": "逆三尊（ネックライン上抜け）",
    "hs_top": "三尊（ネックライン割れ）",
    "cup_handle": "カップウィズハンドル（上抜け）",
    "triangle_up": "三角保ち合いの上抜け",
    "triangle_down": "三角保ち合いの下抜け",
    "flag": "フラッグの上抜け",
    "box_up": "ボックスの上抜け",
    "box_down": "ボックスの下抜け",
    "golden_cross": "ゴールデンクロス",
    "dead_cross": "デッドクロス",
}
SELL_KEYS = {"hs_top", "triangle_down", "box_down", "dead_cross"}


def all_patterns(df: pd.DataFrame, cfg: dict) -> Dict[str, List[dict]]:
    """10C で追加したすべてのパターンを探す。"""
    out: Dict[str, List[dict]] = {}
    out.update(head_shoulders(df, cfg))
    out["cup_handle"] = cup_handle(df, cfg)
    out.update(triangles(df, cfg))
    out["flag"] = flags(df, cfg)
    out.update(boxes(df, cfg))
    out.update(ma_crosses(df, cfg))
    return out


def flags_by_day(df: pd.DataFrame, cfg: dict) -> pd.DataFrame:
    """パターンごとに、サインの日に True を付けた表（バックテスト用）。"""
    found = all_patterns(df, cfg)
    table = pd.DataFrame(False, index=df.index, columns=list(LABELS))
    for key, events in found.items():
        for e in events:
            table.iloc[e["i"], table.columns.get_loc(key)] = True
    return table
