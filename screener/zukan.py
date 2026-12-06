"""図鑑（フェーズ10B）の実例づくり。市場に依存しない。

過去のデータからサイン（形）が出た日を探し、その後の値動きで「うまくいった例」と「ダマシ」に分け、
画面のチャートに描くための小さなデータにする。

分け方（買いの合図の場合。売りの合図は上下を逆にする）:
  ・合図の翌営業日の始値で買ったとする
  ・HORIZON 営業日以内に、終値が「損切りの目安」を下回ったら → ダマシ
  ・下回らずに HORIZON 営業日後の終値が買値より上なら → うまくいった例
  ・どちらでもないもの（損切りの目安は割らないが、HORIZON 日後に買値以下）は実例に使わない
損切りの目安は形ごとに決める（ダブルボトムなら底の安値、窓なら窓の下端 など）。
"""
from __future__ import annotations

import math
from typing import Dict, List, Optional

import numpy as np
import pandas as pd

from . import backtest as bt
from . import indicators as ind
from . import patterns as pat
from . import signals as sig

HORIZON = 20        # 何営業日後まで見て分けるか
EVENT_GAP = 5       # 同じ合図が続けて出たときは、この日数以内の2回目以降を数えない
STOP_LOOKBACK = 5   # 形の範囲がない合図は、直近この日数の安値（高値）を損切りの目安にする
CLEAR_DEPTH_PCT = 5.0   # 実例に選ぶダブル／トリプル: ネックラインが底（天井）からこの%以上離れている
CLEAR_GAP_DAYS = 10     # 同: 底と底（天井と天井）の間がこの営業日数以上
CLEAR_ISLAND_DAYS = 2   # 実例に選ぶアイランド: 島がこの日数以上
MAX_DAILY_MOVE = 0.25   # 実例のチャートに、1日でこの割合を超えて動いた日（データの異常の可能性）があれば使わない
PAD_BEFORE = 25     # チャートに描く、形の前の本数
PAD_AFTER = HORIZON + 5
MAX_BARS = 130      # チャートに描く最大の本数

BUY, SELL = "buy", "sell"
INFO_KEYS = {"atr"}  # 向き（買い・売り）がない指標。実例は「その日」の印だけを描く


# ---------------------------------------------------------------- 結果の判定

def outcome(df: pd.DataFrame, i: int, side: str, stop: float, horizon: int = HORIZON) -> Optional[dict]:
    """i 日目の合図のその後。データが足りない・翌日の始値がすでに損切りの目安を超えている場合は None。

    戻り値: result = "good" / "bad" / "flat"、ret = 騰落率(%)（ダマシは損切りの目安を割った日の終値で計算）、
           days = 何営業日後に決まったか、entry = 買値（翌日の始値）
    """
    if i + horizon >= len(df) or not np.isfinite(stop):
        return None
    entry = float(df["open"].iloc[i + 1])
    if not entry > 0:
        return None
    if (side == BUY and entry <= stop) or (side == SELL and entry >= stop):
        return None  # 翌日の始値ですでに損切りの目安を超えている（その合図では売買できない）
    closes = df["close"].to_numpy(dtype=float)[i + 1 : i + 1 + horizon]
    broken = closes < stop if side == BUY else closes > stop
    if broken.any():
        k = int(np.argmax(broken))
        return {"result": "bad", "ret": round((closes[k] / entry - 1) * 100, 2), "days": k + 1, "entry": entry}
    ret = (closes[-1] / entry - 1) * 100
    good = ret > 0 if side == BUY else ret < 0
    return {"result": "good" if good else "flat", "ret": round(ret, 2), "days": horizon, "entry": entry}


def _event(i, side, stop, start=None, end=None, hl=None, clear=True, points=None) -> dict:
    """clear = 形がはっきりしているか（実例に選ぶかどうかだけに使う。結果の良し悪しとは関係ない）
    points = 形を作る底（天井）の日。チャートに点で示す"""
    return {"i": int(i), "side": side, "stop": float(stop), "start": int(i if start is None else start),
            "end": int(i if end is None else end), "hl": hl or [], "clear": bool(clear), "points": [int(x) for x in (points or [])]}


def _first_days(mask: np.ndarray, gap: int = EVENT_GAP) -> List[int]:
    """True が続くときは最初の日だけにする（gap 日以内の再点灯も数えない）。"""
    days, last = [], -10**9
    for i in np.flatnonzero(mask):
        if i - last > gap:
            days.append(int(i))
        last = i
    return days


def _swing_stop(df: pd.DataFrame, i: int, side: str, back: int) -> float:
    lo = max(0, i - back)
    return float(df["low"].iloc[lo : i + 1].min()) if side == BUY else float(df["high"].iloc[lo : i + 1].max())


# ---------------------------------------------------------------- 逆張りモードのサイン

# 単純な合図: キー → (向き, 形の本数−1)
SIMPLE = {
    "engulfing": (BUY, 1), "harami": (BUY, 1), "doji": (BUY, 0), "hanging_man": (SELL, 0), "harami_top": (SELL, 1),
    "bounce": (BUY, 0), "cond2": (BUY, 0), "cond3": (BUY, 0), "cond4": (BUY, 0),
}


def contrarian_events(df: pd.DataFrame, cfg: dict) -> Dict[str, List[dict]]:
    """逆張りモードで検出しているサインの、過去の出現をすべて集める。"""
    flags = bt.signal_flags(df, cfg)
    high, low = df["high"].to_numpy(float), df["low"].to_numpy(float)
    out: Dict[str, List[dict]] = {}

    for key, (side, span) in SIMPLE.items():
        out[key] = [_event(i, side, _swing_stop(df, i, side, max(span, STOP_LOOKBACK)), i - span, i)
                    for i in _first_days(flags[key].to_numpy())]

    # 窓: 損切りの目安は窓の端
    out["gap_up"] = [_event(i, BUY, high[i - 1], i - 1, i, [{"y": float(high[i - 1]), "label": "窓の下端", "tone": "plain"}])
                     for i in _first_days(flags["gap_up"].to_numpy()) if i >= 1]
    out["two_white"] = [_event(i, BUY, high[i - 2], i - 2, i, [{"y": float(high[i - 2]), "label": "窓の下端", "tone": "plain"}])
                        for i in _first_days(flags["two_white"].to_numpy()) if i >= 2]
    out["two_black"] = [_event(i, SELL, low[i - 2], i - 2, i, [{"y": float(low[i - 2]), "label": "窓の上端", "tone": "plain"}])
                        for i in _first_days(flags["two_black"].to_numpy()) if i >= 2]

    # ダブル／トリプル: 範囲は最初の底（天井）から上抜け（割れ）まで、損切りの目安は底（天井）
    for found, side, names in ((pat.multi_bottoms(df, cfg), BUY, {2: "double_bottom", 3: "triple_bottom"}),
                               (pat.multi_tops(df, cfg), SELL, {2: "double_top", 3: "triple_top"})):
        seen = set()
        for e in found:
            key = names[e["count"]]
            if (key, e["confirmed"]) in seen or e["confirmed"] >= len(df):
                continue
            seen.add((key, e["confirmed"]))
            pts = e["points"]
            stop = float(low[pts].min()) if side == BUY else float(high[pts].max())
            depth = abs(e["neckline"] - stop) / stop * 100
            clear = depth >= CLEAR_DEPTH_PCT and min(np.diff(pts)) >= CLEAR_GAP_DAYS
            out.setdefault(key, []).append(_event(e["confirmed"], side, stop, pts[0], e["breakout"],
                                                  [{"y": e["neckline"], "label": "ネックライン", "tone": "neck"}], clear, pts))
    for key in ("double_bottom", "triple_bottom", "double_top", "triple_top"):
        out.setdefault(key, [])

    # アイランド: 島の部分が範囲、損切りの目安は島の安値（高値）
    # 実例に選ぶのは、島が CLEAR_ISLAND_DAYS 日以上で、底は安値圏・天井は高値圏にできたもの（判定そのものは変えない）
    zone = pat.zone_position(df, cfg).to_numpy()
    z = cfg["zone"]
    def in_zone(e, f):
        part = zone[e["start"] : e["end"] + 1]
        part = part[~np.isnan(part)]
        if not len(part):
            return False  # 安値圏・高値圏を計算できる日数がない
        return bool(part.min() <= z["low_pct"]) if f == BUY else bool(part.max() >= z["high_pct"])
    long_enough = lambda e: e["end"] - e["start"] + 1 >= CLEAR_ISLAND_DAYS  # noqa: E731
    out["island_bottom"] = [_event(e["signal"], BUY, low[e["start"] : e["end"] + 1].min(), e["start"], e["end"],
                                   clear=long_enough(e) and in_zone(e, BUY))
                            for e in pat.island_bottom_signals(df, cfg) if e["signal"] < len(df)]
    out["island_top"] = [_event(e["signal"], SELL, high[e["start"] : e["end"] + 1].max(), e["start"], e["end"],
                                clear=long_enough(e) and in_zone(e, SELL))
                         for e in pat.island_tops(df, cfg) if e["signal"] < len(df)]

    # −2σダイバージェンス: 1番底から確定まで、損切りの目安は2つの底の安いほう
    b = cfg["buy"]
    lower2 = ind.bollinger(df["close"], b["bb_period"], b["bb_ddof"])["lower2"]
    out["divergence"] = [_event(e["confirmed"], BUY, min(low[e["first"]], low[e["second"]]), e["first"], e["second"],
                                points=[e["first"], e["second"]])
                         for e in sig.bb_divergences(df, lower2, cfg) if e["confirmed"] < len(df)]
    return out


# ---------------------------------------------------------------- 参考例（アプリの判定には使っていない指標）

def _cross_up(a: pd.Series, b) -> np.ndarray:
    """a が b を下から上に抜けた日。"""
    b = b if isinstance(b, pd.Series) else pd.Series(b, index=a.index)
    return ((a > b) & (a.shift(1) <= b.shift(1))).fillna(False).to_numpy(dtype=bool)


REF_STOP_LOOKBACK = 10


def reference_events(df: pd.DataFrame) -> Dict[str, List[dict]]:
    """図鑑の参考例に使う、一般的な合図の日（RSI の30上抜けなど）。"""
    close = df["close"]
    out: Dict[str, np.ndarray] = {}
    r = ind.rsi(close)
    out["rsi"] = _cross_up(r, 30.0)
    m = ind.macd(close)
    out["macd"] = _cross_up(m["macd"], m["signal"]) & (m["macd"] < 0).to_numpy()
    st = ind.stochastics(df)
    out["stochastics"] = _cross_up(st["k"], st["d"]) & (st["d"] < 20).to_numpy()
    d = ind.adx(df)
    out["adx"] = _cross_up(d["plus"], d["minus"]) & ((d["adx"] >= 20) & (d["adx"] > d["adx"].shift(5))).to_numpy()
    p = ind.parabolic_sar(df)
    up = p["up"].to_numpy(dtype=bool)
    out["parabolic"] = np.r_[False, up[1:] & ~up[:-1]]
    ic = ind.ichimoku(df)
    top = ic[["span_a", "span_b"]].max(axis=1, skipna=False)
    out["ichimoku"] = _cross_up(close, top) & top.notna().to_numpy()
    o = ind.obv(df)
    # OBV が60日の高値を更新したのに、株価は60日の高値から5%以上下にある（出来高が先行している）
    out["obv"] = ((o >= o.rolling(60).max()) & (close < close.rolling(60).max() * 0.95)).to_numpy(dtype=bool)
    a = ind.atr(df)
    # ATR（終値に対する割合）が、40日前の1.8倍以上になった日（値動きが急に大きくなった）
    rel = a / close
    out["atr"] = (rel >= rel.shift(40) * 1.8).fillna(False).to_numpy(dtype=bool)
    return {key: [_event(i, BUY, _swing_stop(df, i, BUY, REF_STOP_LOOKBACK)) for i in _first_days(mask, 20 if key in ("obv", "atr") else EVENT_GAP)]
            for key, mask in out.items()}


# ---------------------------------------------------------------- チャートに重ねる線

def _vals(series: pd.Series, lo: int, hi: int, digits: int) -> list:
    return [None if v is None or not math.isfinite(v) else round(float(v), digits) for v in series.iloc[lo : hi + 1]]


def overlays(key: str, df: pd.DataFrame, cfg: dict, lo: int, hi: int, digits: int) -> dict:
    """項目ごとに、チャートに重ねる線（main）と下段の指標（sub）を作る。"""
    close = df["close"]
    v = lambda s, d=digits: _vals(s, lo, hi, d)  # noqa: E731
    main, sub = [], None
    ma = cfg["ma"]
    b = cfg["buy"]
    if key in ("cond2", "bounce"):
        main.append({"vals": v(ind.sma(close, ma["mid"])), "tone": "b", "label": f"{ma['mid']}日線"})
    if key == "bounce":
        main.append({"vals": v(ind.sma(close, ma["long"])), "tone": "c", "label": f"{ma['long']}日線"})
    if key in ("cond3", "divergence"):
        bb = ind.bollinger(close, b["bb_period"], b["bb_ddof"])
        main += [{"vals": v(bb["mid"]), "tone": "b", "label": f"中心線（{b['bb_period']}日）"},
                 {"vals": v(bb["upper2"]), "tone": "band", "label": "+2σ", "dash": True},
                 {"vals": v(bb["lower2"]), "tone": "band", "label": "−2σ", "dash": True}]
        if key == "cond3":
            main.append({"vals": v(bb["lower3"]), "tone": "band", "label": "−3σ", "dash": True})
    if key == "cond4":
        sub = {"label": f"RCI（{b['rci_period']}日）", "range": [-100, 100],
               "levels": [{"v": b["rci_max"], "label": str(b["rci_max"])}, {"v": 0, "label": "0"}],
               "series": [{"vals": v(ind.rci(close, b["rci_period"]), 1), "tone": "b"}]}
    if key in ("golden_cross", "dead_cross"):
        mc = cfg["chart_patterns"]["ma_cross"]
        main += [{"vals": v(ind.sma(close, mc["fast"])), "tone": "a", "label": f"{mc['fast']}日線"},
                 {"vals": v(ind.sma(close, mc["slow"])), "tone": "c", "label": f"{mc['slow']}日線"}]
    if key in ("vcp", "breakout"):
        mm = cfg["momentum"]["ma"]
        main.append({"vals": v(ind.sma(close, mm["fast"])), "tone": "a", "label": f"{mm['fast']}日線"})
    if key == "rsi":
        sub = {"label": "RSI（14日）", "range": [0, 100], "levels": [{"v": 70, "label": "70"}, {"v": 30, "label": "30"}],
               "series": [{"vals": v(ind.rsi(close), 1), "tone": "b"}]}
    if key == "macd":
        m = ind.macd(close)
        sub = {"label": "MACD（12・26・9）", "levels": [{"v": 0, "label": "0"}], "bars": v(m["hist"]),
               "series": [{"vals": v(m["macd"]), "tone": "a", "label": "MACD"}, {"vals": v(m["signal"]), "tone": "c", "label": "シグナル"}]}
    if key == "stochastics":
        st = ind.stochastics(df)
        sub = {"label": "ストキャスティクス（14・3・3）", "range": [0, 100], "levels": [{"v": 80, "label": "80"}, {"v": 20, "label": "20"}],
               "series": [{"vals": v(st["k"], 1), "tone": "a", "label": "%K"}, {"vals": v(st["d"], 1), "tone": "c", "label": "%D"}]}
    if key == "adx":
        d = ind.adx(df)
        sub = {"label": "DMI / ADX（14日）", "levels": [{"v": 20, "label": "20"}],
               "series": [{"vals": v(d["plus"], 1), "tone": "a", "label": "+DI"}, {"vals": v(d["minus"], 1), "tone": "c", "label": "−DI"},
                          {"vals": v(d["adx"], 1), "tone": "b", "label": "ADX"}]}
    if key == "atr":
        sub = {"label": "ATR（14日）", "series": [{"vals": v(ind.atr(df)), "tone": "c"}]}
    if key == "obv":
        sub = {"label": "OBV", "series": [{"vals": v(ind.obv(df), 0), "tone": "c"}]}
    if key == "parabolic":
        main.append({"vals": v(ind.parabolic_sar(df)["sar"]), "tone": "c", "label": "SAR", "dots": True})
    if key == "ichimoku":
        ic = ind.ichimoku(df)
        main += [{"vals": v(ic["tenkan"]), "tone": "a", "label": "転換線"}, {"vals": v(ic["kijun"]), "tone": "c", "label": "基準線"}]
        return {"main": main, "sub": sub, "cloud": [v(ic["span_a"]), v(ic["span_b"])]}
    return {"main": main, "sub": sub}


# ---------------------------------------------------------------- 画面用のデータ

def window_of(event: dict, n: int) -> tuple:
    """チャートに描く範囲（行番号の始まりと終わり）。"""
    hi = min(n - 1, event["i"] + PAD_AFTER)
    lo = max(0, min(event["start"], event["i"]) - PAD_BEFORE)
    if hi - lo + 1 > MAX_BARS:
        lo = hi - MAX_BARS + 1
    return lo, hi


def example_payload(df: pd.DataFrame, event: dict, result: dict, key: str, cfg: dict, digits: int, meta: dict) -> dict:
    """実例1件分の、画面に描くためのデータ。meta には code / name を入れる。"""
    lo, hi = window_of(event, len(df))
    r = lambda s, d=digits: _vals(s, lo, hi, d)  # noqa: E731
    stop_i = event["i"] + result["days"] if result["result"] == "bad" else None
    return {
        **meta,
        "date": df.index[event["i"]].strftime("%Y-%m-%d"),
        "side": "info" if key in INFO_KEYS else event["side"],
        "result": result["result"],
        "ret": result["ret"],
        "days": result["days"],
        "entry": round(result["entry"], digits),
        "stop": round(event["stop"], digits),
        "t": [d.strftime("%Y-%m-%d") for d in df.index[lo : hi + 1]],
        "o": r(df["open"]), "h": r(df["high"]), "l": r(df["low"]), "c": r(df["close"]),
        "v": r(df["volume"], 0),
        "zone": [max(0, event["start"] - lo), event["end"] - lo],
        "signal": event["i"] - lo,
        "stop_i": None if stop_i is None else stop_i - lo,
        "eval_i": event["i"] + HORIZON - lo,
        "hl": [{**h, "y": round(h["y"], digits)} for h in event["hl"]],
        "seg": [{**g, "a": [g["a"][0] - lo, round(g["a"][1], digits)], "b": [g["b"][0] - lo, round(g["b"][1], digits)]}
                for g in event.get("seg", []) if lo <= g["a"][0] and g["b"][0] <= hi],
        "points": [x - lo for x in event.get("points", []) if lo <= x <= hi],
        "point_label": event.get("point_label"),
        "info": event.get("info", {}),
        **overlays(key, df, cfg, lo, hi, digits),
    }


MIN_DAYS_APART = 30  # 実例どうしの合図の日を、この暦日数以上離す（同じ相場の日に偏らないように）


def pick_examples(candidates: List[dict], per_kind: int = 2, exclude: frozenset = frozenset()) -> Dict[str, List[dict]]:
    """候補から「うまくいった例」「ダマシ」をそれぞれ per_kind 件ずつ選ぶ。

    成績のよさでは選ばない。新しい順に、同じ銘柄が重ならず、合図の日が MIN_DAYS_APART 日以上離れるように選ぶ。
    形がはっきりしない候補（clear が False）と、目で見て形が図と合わなかった候補（exclude の "コード:日付"）は選ばない。
    candidates の各要素: code / date / result を含む辞書
    """
    out = {"good": [], "bad": []}
    days = lambda d: pd.Timestamp(d).toordinal()  # noqa: E731
    for kind in out:
        used = set()
        chosen_days: List[int] = []
        for c in sorted((c for c in candidates if c["result"] == kind), key=lambda c: c["date"], reverse=True):
            if c["code"] in used or f"{c['code']}:{c['date']}" in exclude or not c.get("clear", True):
                continue
            if any(abs(days(c["date"]) - d) < MIN_DAYS_APART for d in chosen_days):
                continue
            out[kind].append(c)
            used.add(c["code"])
            chosen_days.append(days(c["date"]))
            if len(out[kind]) >= per_kind:
                break
    return out


# ---------------------------------------------------------------- 順張りモード（VCP）

def vcp_events(df: pd.DataFrame, breakout_days: np.ndarray, cfg: dict, window: int = 320) -> List[dict]:
    """VCP のブレイクアウトの日ごとに、形の範囲・ピボット・損切りの目安（最後の押しの安値）を求める。"""
    from . import momentum as mo

    out = []
    for t in np.flatnonzero(breakout_days):
        lo = max(0, t - window + 1)
        found = mo.find_vcp(df.iloc[lo : t + 1], cfg)
        if found is None or not found["legs"]:
            continue
        legs = found["legs"]
        out.append(_event(t, BUY, legs[-1]["low"], lo + legs[0]["high_i"], lo + found["pivot_i"],
                          [{"y": float(found["pivot"]), "label": "ピボット", "tone": "pivot"}],
                          points=[lo + leg["low_i"] for leg in legs]))
    return out
