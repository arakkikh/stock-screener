"""市場の健康状態（ディストリビューションデー／フォロースルーデー）。市場に依存しない。

一般的な定義をもとにした自前の実装。数字は config/thresholds.yaml の health:（仮置き）。
  ・ディストリビューションデー（DD）: 指数が前日比 dd_drop_pct% 以上下げ、出来高が前日より多い日。
    dd_expire_days 営業日たつか、その日の終値から dd_expire_gain_pct% 上がったら消える
  ・反発の試み: 調整中、安値を付けたあとに前日より上げて終わった日を1日目として数える。
    数えている途中で安値（日中の安値）を割ったら、数え直す
  ・フォロースルーデー（FTD）: 反発の ftd_min_day 日目以降に、前日比 ftd_gain_pct% 以上上げ、
    出来高が前日より多い日
  ・状態: uptrend 上昇 / pressure 圧力 / correction 調整 / rally 反発（FTD 待ち）
    上昇・圧力 → 調整: 有効な DD が correction_dd 以上で、上昇・圧力の間の最高値から
                       correction_dd_drawdown_pct% 以上下落 / 最高値から correction_drawdown_pct% 以上下落 /
                       FTD の前の安値を割った（FTD の失敗）
    上昇 ⇔ 圧力: 有効な DD が pressure_dd 以上かどうか
各日の判定はその日までのデータだけで行う（後から分かる情報は使わない）。
"""
from __future__ import annotations

from typing import Dict, List, Optional

import numpy as np
import pandas as pd

STATES = ("uptrend", "pressure", "correction", "rally")
CODE = {"uptrend": "u", "pressure": "p", "correction": "c", "rally": "r"}  # 画面用の1文字
EPS = 1e-9


def first_volume_day(df: pd.DataFrame) -> Optional[int]:
    """出来高が2日続けて取れる最初の行（DD・FTD は前日の出来高と比べるので、それより前は判定しない）。"""
    vol = df["volume"].fillna(0).to_numpy()
    ok = (vol[1:] > 0) & (vol[:-1] > 0)
    idx = np.flatnonzero(ok)
    return int(idx[0]) if len(idx) else None


def compute(df: pd.DataFrame, cfg: dict) -> pd.DataFrame:
    """日足（open/high/low/close/volume）から、日ごとの健康状態を求める。

    出来高が取れるようになった日から計算する。戻り値の列:
      change   前日比(%)、dd その日が DD か、dd_active 有効な DD の数、ftd その日が FTD か、
      state    状態、rally_day 反発の何日目か（反発中のみ）、last_ftd 直近の FTD の日付、
      drawdown 上昇・圧力の間の最高値からの下落率(%)
    """
    h = cfg["health"]
    start = first_volume_day(df)
    if start is None:
        return pd.DataFrame(columns=["change", "dd", "dd_active", "ftd", "state", "rally_day", "last_ftd", "drawdown"])
    df = df.iloc[start:]
    dates = [d.strftime("%Y-%m-%d") for d in df.index]
    close, low, vol = df["close"].to_numpy(float), df["low"].to_numpy(float), df["volume"].fillna(0).to_numpy(float)
    n = len(df)

    state, peak = "uptrend", close[0]
    corr_low: Optional[float] = None   # 調整・反発中の安値
    ftd_low: Optional[float] = None    # 直近の FTD の前の安値（割ったら FTD は失敗とみなす）
    rally_day, last_ftd = 0, None
    active: List[tuple] = []           # 有効な DD の (行番号, 終値)
    rows = {k: [] for k in ("change", "dd", "dd_active", "ftd", "state", "rally_day", "last_ftd", "drawdown")}

    def record(i, change, dd, ftd, drawdown):
        rows["change"].append(change)
        rows["dd"].append(dd)
        rows["dd_active"].append(len(active))
        rows["ftd"].append(ftd)
        rows["state"].append(state)
        rows["rally_day"].append(rally_day if state == "rally" else 0)
        rows["last_ftd"].append(last_ftd)
        rows["drawdown"].append(drawdown)

    record(0, np.nan, False, False, 0.0)
    for i in range(1, n):
        change = (close[i] / close[i - 1] - 1) * 100
        volume_up = vol[i] > 0 and vol[i - 1] > 0 and vol[i] > vol[i - 1]
        # 古い DD・その後に大きく上がった DD を消す
        active = [(j, c) for j, c in active
                  if i - j < h["dd_expire_days"] and close[i] < c * (1 + h["dd_expire_gain_pct"] / 100) - EPS]
        is_dd = change <= -h["dd_drop_pct"] + EPS and volume_up
        if is_dd:
            active.append((i, close[i]))
        ftd = False
        drawdown = 0.0

        if state in ("uptrend", "pressure"):
            peak = max(peak, close[i])
            drawdown = (close[i] / peak - 1) * 100
            failed = ftd_low is not None and low[i] < ftd_low
            weak = len(active) >= h["correction_dd"] and drawdown <= -h["correction_dd_drawdown_pct"] + EPS
            if weak or drawdown <= -h["correction_drawdown_pct"] + EPS or failed:
                state, corr_low, rally_day, ftd_low = "correction", low[i], 0, None
            else:
                state = "pressure" if len(active) >= h["pressure_dd"] else "uptrend"
        elif state == "correction":
            if low[i] < corr_low:
                corr_low = low[i]               # 安値を更新（まだ反発していない）
            elif change > 0:
                state, rally_day = "rally", 1   # 安値を割らずに上げて終わった → 反発1日目
        elif state == "rally":
            if low[i] < corr_low:
                state, corr_low, rally_day = "correction", low[i], 0   # 安値を割ったので数え直す
            else:
                rally_day += 1
                if rally_day >= h["ftd_min_day"] and change >= h["ftd_gain_pct"] - EPS and volume_up:
                    ftd, last_ftd = True, dates[i]
                    state, peak, ftd_low = "uptrend", close[i], corr_low
                    if h["ftd_resets_dd"]:
                        active = []
                    state = "pressure" if len(active) >= h["pressure_dd"] else "uptrend"
        record(i, change, is_dd, ftd, drawdown)

    out = pd.DataFrame(rows, index=df.index)
    out["close"] = close
    return out


def since(table: pd.DataFrame) -> Optional[str]:
    """今の状態になった日。"""
    s = table["state"]
    if s.empty:
        return None
    changed = s.ne(s.shift())
    return s.index[np.flatnonzero(changed.to_numpy())[-1]].strftime("%Y-%m-%d")


def _r(v, d=2):
    return None if v is None or (isinstance(v, float) and np.isnan(v)) else round(float(v), d)


def latest(table: pd.DataFrame, key: str, name: str, note: str) -> dict:
    """カードに出す最新の状態と根拠。"""
    last = table.iloc[-1]
    prev_state = table["state"].iloc[-2] if len(table) >= 2 else None
    dd_dates = [d.strftime("%Y-%m-%d") for d in table.index[-60:][table["dd"].iloc[-60:].to_numpy(bool)]]
    return {
        "key": key, "name": name, "note": note,
        "date": table.index[-1].strftime("%Y-%m-%d"),
        "state": last["state"], "prev_state": prev_state, "since": since(table),
        "dd_active": int(last["dd_active"]), "dd_recent": dd_dates[-int(last["dd_active"]):] if last["dd_active"] else [],
        "rally_day": int(last["rally_day"]), "last_ftd": last["last_ftd"], "ftd_today": bool(last["ftd"]),
        "change": _r(last["change"]), "drawdown": _r(last["drawdown"], 1), "close": _r(last["close"]),
        "start": table.index[0].strftime("%Y-%m-%d"),
    }


def history(table: pd.DataFrame) -> dict:
    """履歴画面用。状態は1日1文字の文字列にして小さくする。"""
    return {
        "t": [d.strftime("%Y-%m-%d") for d in table.index],
        "c": [_r(v) for v in table["close"].to_numpy()],
        "s": "".join(CODE[s] for s in table["state"]),
        "dd": [i for i, v in enumerate(table["dd"].to_numpy(bool)) if v],
        "ftd": [i for i, v in enumerate(table["ftd"].to_numpy(bool)) if v],
    }


def by_date(table: pd.DataFrame) -> Dict[str, str]:
    return {d.strftime("%Y-%m-%d"): s for d, s in table["state"].items()}
