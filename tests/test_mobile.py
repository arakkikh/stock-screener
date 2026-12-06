"""iPhone の大きさ（幅390px）で、フェーズ9の画面が横にはみ出さず、エラーなく表示されることを確かめる。

Safari と同じ WebKit で、公開する docs/ をそのまま開く。記録はテスト用の架空のもの（ブラウザ内だけ）。
"""
import functools
import http.server
import json
import threading
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
sync_api = pytest.importorskip("playwright.sync_api", reason="playwright が入っていません")

WIDTH = 390


def _sample_code():
    data = json.loads((ROOT / "docs" / "data" / "jp.json").read_text(encoding="utf-8"))
    return data["stocks"][0]["code"]


SEED = """async (code) => {
  const pos = [];
  for (let i = 0; i < 12; i++) {
    const buy = new Date(Date.UTC(2026, 9, 1 + i * 3)).toISOString().slice(0, 10);
    const sell = new Date(Date.UTC(2026, 9, 3 + i * 3 + (i % 2 ? 6 : 1))).toISOString().slice(0, 10);
    const win = i % 2 === 0;
    pos.push({ id: "m" + i, market: "jp", code, name: "テスト用の銘柄（とても長い名前の会社 ホールディングス）", kind: "contrarian",
      methodId: win ? "minervini" : "none", buyDate: buy, buyPrice: 1000, qty: 100, reason: win ? "mo" : "other", stop: 950, stop0: 950,
      memo: { why: "急落", basis: "乖離", lose: "続落" },
      sell: { date: sell, price: win ? 1080 : 950, fee: 0, reason: "利確（ルールどおり）", note: "", violations: {}, checks: [{ text: "決算前に手仕舞う", kept: win }] } });
  }
  pos.push({ id: "open1", market: "jp", code, name: "保有中の銘柄", kind: "contrarian", methodId: "choruko", buyDate: "2026-11-20",
    buyPrice: 1000, qty: 100, reason: "c2", stop: 950, stop0: 950, memo: { why: "a", basis: "b", lose: "c" }, badNews: false });
  pos.push({ id: "fund1", market: "jp", code: "", name: "全世界株式インデックス・ファンド", manual: true, asset: "fund", kind: "contrarian",
    methodId: "longterm", buyDate: "2026-11-01", buyPrice: 25000.5, qty: 1.234, reason: "other", memo: {}, plan: { take: "", stop: "" } });
  localStorage.setItem("screener:positions", JSON.stringify(pos));
  const diary = await import("./js/diary.js");
  for (let i = 0; i < 12; i++) await diary.saveTrade({ id: "m" + i, mood: i % 2 ? "焦り" : "落ち着き", confidence: 1 + (i % 5), tags: ["テスト"] });
  await diary.addNote("open1", "2026-11-25", "出来高が減ってきた。とても長いメモでも折り返して表示されることを確かめるための文章です。");
  await diary.saveDaily({ id: "2026-11-25", mood: "退屈", ruleKept: "yes", text: "様子見", skipped: [{ market: "jp", code, name: "見送った銘柄", reason: "高値圏", closeAtNote: 1000, inUniverse: true }] });
}"""

SCREENS = [
    ("#diary", "振り返り待ち"),
    ("#diary/cal/2026-11", "カレンダー"),
    ("#diary/day/2026-11-25", "見送った銘柄のその後"),
    ("#diary/t/open1", "保有中のメモ"),
    ("#diary/t/m1", "決済後の振り返り"),
    ("#diary/review/month/2026-10", "目立つパターン"),
    ("#diary/ai", "送る内容の全文"),
    ("#portfolio", "対象外の銘柄を手入力で登録"),
    ("#portfolio/manual", "対象外の銘柄を手入力で登録"),
    ("#portfolio/methods", "手法"),
    ("#portfolio/stats", "手法別"),
    # フェーズ10: 図鑑
    ("#zukan", "テクニカル分析の図鑑"),
    ("#zukan/order", "初めての人向けの読む順番"),
    ("#zukan/i/triangle", "下降三角形"),
    ("#zukan/i/macd", "シグナル線"),
    ("#zukan/i/candle-basics", "ローソク足"),
    # フェーズ10B: 実データとの連動（実例・成績・今出ている銘柄）
    ("#zukan/i/double-bottom", "ダマシになった例"),
    ("#zukan/i/rsi", "参考例"),
    ("#zukan/i/vcp", "バックテストの成績"),
    # フェーズ10C: 追加したパターン（実例・成績）と検証結果のページ
    ("#zukan/i/triangle", "バックテストの成績"),
    ("#jp/bt", "チャートパターン（フェーズ10Cで追加）"),
    # フェーズ10D: クイズ
    ("#zukan/quiz", "図鑑のクイズ"),
]


def test_phase9_screens_fit_iphone_width():
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(ROOT / "docs"))
    handler.log_message = lambda *args, **kwargs: None
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{server.server_address[1]}/"
    code = _sample_code()
    problems = []
    try:
        with sync_api.sync_playwright() as p:
            try:
                browser = p.webkit.launch()
            except Exception as err:  # ブラウザ本体が未導入
                pytest.skip(f"WebKit を起動できません: {err}")
            context = browser.new_context(viewport={"width": WIDTH, "height": 844}, device_scale_factor=3, is_mobile=True, has_touch=True)
            page = context.new_page()
            errors = []
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.goto(base + "#portfolio")
            page.wait_for_selector("#app section", timeout=20000)
            page.wait_for_load_state("networkidle")
            page.evaluate(SEED, code)
            screens = SCREENS + [(f"#portfolio/new/jp/{code}", "計画")]
            for i, (hash_, text) in enumerate(screens):
                # 前の画面の読み込みが終わってから移る（途中で切ると WebKit が読み込み中断をエラーとして出すため）
                page.wait_for_load_state("networkidle")
                page.goto(f"{base}?s={i}{hash_}")
                try:
                    page.wait_for_function("(t) => document.getElementById('app').textContent.includes(t)", arg=text, timeout=20000)
                except Exception:
                    problems.append(f"{hash_}: 「{text}」が表示されません")
                    continue
                page.wait_for_load_state("networkidle")
                page.wait_for_timeout(300)
                width = page.evaluate("document.documentElement.scrollWidth")
                if width > WIDTH + 1:
                    wide = page.evaluate(
                        """(w) => [...document.querySelectorAll('#app *')].filter((e) => e.getBoundingClientRect().right > w + 1)
                             .slice(0, 3).map((e) => e.tagName + '.' + e.className + ' ' + (e.textContent || '').trim().slice(0, 30))""",
                        WIDTH,
                    )
                    problems.append(f"{hash_}: 横にはみ出しています（幅 {width}px）: {wide}")
            # 上のタブ（6つ）が1行に収まる
            tabs = page.evaluate("[...document.querySelectorAll('#market-tabs a')].map((a) => a.getBoundingClientRect().top)")
            if len(set(round(t) for t in tabs)) != 1:
                problems.append(f"上のタブが1行に収まっていません: {tabs}")
            browser.close()
    finally:
        server.shutdown()
    assert errors == [], errors
    assert problems == [], "\n".join(problems)
