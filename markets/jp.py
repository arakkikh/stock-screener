from . import Market

MARKET = Market(
    key="jp",
    label="日本株",
    currency="JPY",
    decimals=1,
    calendar="XTKS",
    ticker_suffix=".T",
    index_ticker="^N225",
    index_name="日経平均",
    # 日経VIは日経の著作物で再配布できないため自動取得しない（画面で手入力）
    vol_ticker=None,
    vol_name="日経VI",
    vol_url="https://indexes.nikkei.co.jp/nkave/index/profile?idx=nk225vi",
    fear_greed_url="",
    universe_name="TOPIX Core30 + Large70",
    momentum_universe_name="TOPIX 500",
    # TOPIX は取得元に指数がないため、TOPIX連動ETF（1348）の値段と出来高で代用する（1306 は取得元のデータに異常値があるため使わない）
    health_indices=(
        ("n225", "日経平均", "^N225", "出来高は2002年6月から取得できるため、判定もそこから"),
        ("topix", "TOPIX", "1348.T", "TOPIX連動ETF（1348 MAXIS TOPIX上場投信）の値段と出来高で代用。出来高はETFの売買で、市場全体の売買ではありません。2009年8月から"),
    ),
)
