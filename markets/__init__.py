"""市場ごとの違い（ティッカーの書き方・基準指数・取引所カレンダーなど）をまとめる。"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Optional


@dataclass(frozen=True)
class Market:
    key: str                 # "jp" / "us"
    label: str               # 画面のタブ名
    currency: str            # 表示通貨
    decimals: int            # 株価の小数点以下の桁数
    calendar: str            # 取引所カレンダー（exchange_calendars の名前）
    ticker_suffix: str       # yfinance のティッカーに付ける文字
    index_ticker: str        # 基準指数
    index_name: str
    vol_ticker: Optional[str]  # 恐怖指数（自動取得できない市場は None → 画面で手入力）
    vol_name: str
    vol_url: str             # 恐怖指数を確認できるページ
    fear_greed_url: str      # Fear & Greed を確認できるページ（手入力用）
    settle_minutes: int = 60  # 引けからこの分数が過ぎたら、その日のデータを確定とみなす
    universe_name: str = ""           # 逆張りの対象銘柄の呼び名
    momentum_universe_name: str = ""  # 順張りの対象銘柄の呼び名
    sector_etfs: tuple = ()           # (セクター名, ETFのティッカー) の組。セクター強弱の参考に並べる（米国株のみ）
    # 市場の健康状態を見る指数: (キー, 名前, ティッカー, 注記)。先頭が、検証・追跡・通知の基準にする指数
    health_indices: tuple = ()

    def ticker(self, code: str) -> str:
        return code + self.ticker_suffix


def get(key: str) -> Market:
    from . import jp, us

    return {"jp": jp.MARKET, "us": us.MARKET}[key]
