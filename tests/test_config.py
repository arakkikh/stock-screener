import pytest

from screener.config import _merge, load_thresholds


def test_market_overrides_default():
    assert load_thresholds("jp")["thermometer"]["vol_index_min"] == 50
    assert load_thresholds("us")["thermometer"]["vol_index_min"] == 30


def test_values_not_overridden_come_from_default():
    for market in ("jp", "us"):
        cfg = load_thresholds(market)
        assert cfg["thermometer"]["fear_greed_max"] == 20
        assert cfg["buy"]["drop_pct"] == -2.5
        assert cfg["ma"] == {"short": 5, "mid": 25, "long": 100}


def test_merge_does_not_change_the_original():
    base = {"a": {"x": 1, "y": 2}}
    merged = _merge(base, {"a": {"y": 9}})
    assert merged == {"a": {"x": 1, "y": 9}}
    assert base == {"a": {"x": 1, "y": 2}}


def test_unknown_market_is_rejected():
    with pytest.raises(ValueError):
        load_thresholds("uk")


def test_sizing_lot_differs_by_market():
    # 日本株は100株単位、米国株は1株単位。その他の資金管理の値は共通
    jp, us = load_thresholds("jp")["sizing"], load_thresholds("us")["sizing"]
    assert (jp["lot"], us["lot"]) == (100, 1)
    assert jp["risk_pct"] == us["risk_pct"] == 1.0
    assert jp["max_stock_pct"] < jp["max_sector_pct"]


def test_stats_min_samples_is_positive():
    assert load_thresholds("jp")["stats"]["min_samples"] >= 1


def test_diary_defaults_in_screen_code_match_thresholds():
    # 画面のコード（advice.js）は、データの更新前でも動くように同じ値を持っている。食い違っていないこと
    import re
    from pathlib import Path

    diary = load_thresholds("jp")["diary"]
    text = (Path(__file__).resolve().parent.parent / "docs" / "js" / "advice.js").read_text(encoding="utf-8")
    block = text[text.index("export const DIARY_DEFAULTS"):text.index("export function diaryConfig")]
    for key, value in diary["advice"].items():
        assert re.search(rf"\b{key}: {re.escape(str(value))},", block), f"advice.js の {key} が {value} ではありません"
    for site in diary["ai_sites"]:
        assert f'name: "{site["name"]}", url: "{site["url"]}"' in block
        assert site["url"].startswith("https://")
