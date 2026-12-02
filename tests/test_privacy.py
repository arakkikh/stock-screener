"""個人情報（資金・保有・売買記録・損益・手法・日記・感情・メモ・画像）がリポジトリに入らないことの確認。

これらはブラウザの localStorage と IndexedDB にだけ保存する決まり。公開データ（docs/data）や画面のコードに、
保存・送信の経路ができていないかを機械的に調べる。
"""
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PERSONAL_KEYS = (
    "positions", "settings:money", "buyPrice", "stop0", "riskPct", "violations", "sd:mkt:jp", "sd:stock",
    # フェーズ9: 手法・日記（IndexedDB）
    "methodId", "methodLog", "methodHeld", "methodAtSell", "violationKeys", "noRules", "imagesIncluded",
    "confidence", "mood", "closeAtNote", "asPlanned", "sellWhy", "ruleKept",
)
DIARY_DB = "stock-screener-diary"


def test_public_data_has_no_personal_records():
    for path in (ROOT / "docs" / "data").rglob("*.json"):
        text = path.read_text(encoding="utf-8")
        for key in PERSONAL_KEYS:
            assert f'"{key}"' not in text, f"{path.relative_to(ROOT)} に個人の記録らしき項目 {key} があります"


def test_no_exported_backup_is_committed():
    # 画面の「エクスポート」で作ったファイル（stock-screener-日付.json）がリポジトリに入っていない
    for path in ROOT.rglob("*.json"):
        if ".venv" in path.parts or "node_modules" in path.parts:
            continue
        if path.name.startswith("stock-screener-"):
            raise AssertionError(f"エクスポートしたファイルがあります: {path.relative_to(ROOT)}")
        if path.stat().st_size < 2_000_000:
            try:
                data = json.loads(path.read_text(encoding="utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError):
                continue
            assert not (isinstance(data, dict) and data.get("app") == "stock-screener"), path


def test_screen_code_never_sends_data_out():
    # 画面のコードは JSON を読む（GET）だけで、外へ送る手段を使っていない
    forbidden = re.compile(r"sendBeacon|XMLHttpRequest|WebSocket|method\s*:\s*[\"'](POST|PUT|PATCH)")
    for path in (ROOT / "docs" / "js").glob("*.js"):
        text = path.read_text(encoding="utf-8")
        assert not forbidden.search(text), f"{path.name} に外へ送る処理があります"
        for call in re.findall(r"fetch\(([^)]*)\)", text):
            assert "localStorage" not in call and "store" not in call, f"{path.name}: {call}"


def test_python_never_touches_browser_storage_keys():
    for path in list((ROOT / "scripts").glob("*.py")) + list((ROOT / "screener").glob("*.py")):
        text = path.read_text(encoding="utf-8")
        assert "settings:money" not in text and "screener:positions" not in text, path


def test_notification_log_hides_message_url_and_watchlist(monkeypatch, capsys):
    # 公開リポジトリの Actions のログは誰でも見られる。文面・送り先・ウォッチリストを出さないこと
    import sys
    sys.path.insert(0, str(ROOT / "scripts"))
    import notify as script

    sent = {}
    monkeypatch.setattr(script, "send", lambda url, text: sent.update(url=url, text=text))
    monkeypatch.setenv("DISCORD_WEBHOOK_URL", "https://discord.example/api/webhooks/SECRET-TOKEN")
    data = json.loads((ROOT / "docs" / "data" / "jp.json").read_text(encoding="utf-8"))
    watched = data["stocks"][0]
    monkeypatch.setenv("WATCHLIST", f"jp:{watched['code']}")
    monkeypatch.setattr(sys, "argv", ["notify.py", "--market", "jp"])
    script.main()
    out = capsys.readouterr()
    log = out.out + out.err
    assert "SECRET-TOKEN" not in log and "discord.example" not in log
    assert watched["code"] not in log and watched["name"] not in log
    if sent:
        assert sent["url"].endswith("SECRET-TOKEN")


def test_diary_database_is_only_used_inside_the_browser():
    # 手法・日記は IndexedDB に保存する。触ってよいのは db.js だけで、db.js には通信の処理がない
    for path in (ROOT / "docs" / "js").glob("*.js"):
        text = path.read_text(encoding="utf-8")
        if path.name == "db.js":
            assert "fetch(" not in text and "import(" not in text, "db.js に通信の処理があります"
            assert f'"{DIARY_DB}"' in text
        else:
            assert "indexedDB" not in text, f"{path.name} が IndexedDB を直接使っています（db.js を通すこと）"


def test_diary_is_never_referenced_by_scripts_actions_or_notifications():
    # データ更新・通知（Python と GitHub Actions）は、手法・日記の保存先を一切知らない
    paths = list((ROOT / "scripts").glob("*.py")) + list((ROOT / "screener").glob("*.py")) + list((ROOT / "markets").glob("*.py"))
    paths += list((ROOT / ".github" / "workflows").glob("*.yml"))
    for path in paths:
        text = path.read_text(encoding="utf-8")
        for word in (DIARY_DB, "indexedDB", "methodId", "methodLog", "closeAtNote", "asPlanned", "ruleKept"):
            assert word not in text, f"{path.relative_to(ROOT)} に {word} があります"


def test_ai_consultation_only_copies_and_never_sends():
    # 「AIに相談」は相談文を作ってコピーするだけ。AIのサイトはデータを付けずに開く（API も使わない）
    import yaml

    text = (ROOT / "docs" / "js" / "aiexport.js").read_text(encoding="utf-8")
    assert "fetch(" not in text and "https://" not in text and "window.open" not in text
    view = (ROOT / "docs" / "js" / "diaryview.js").read_text(encoding="utf-8")
    assert "fetch(" not in view and "window.open" not in view
    assert "encodeURIComponent(text" not in view and "?q=" not in view
    sites = yaml.safe_load((ROOT / "config" / "thresholds.yaml").read_text(encoding="utf-8"))["default"]["diary"]["ai_sites"]
    for site in sites:
        assert site["url"].startswith("https://") and "?" not in site["url"] and "#" not in site["url"], site
