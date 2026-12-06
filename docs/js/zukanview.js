// 図鑑（フェーズ10A）の画面。一覧・検索・絞り込み・お気に入り・既読・読む順番・項目ページ。
// お気に入りと既読は、この端末のブラウザの中にだけ保存する。
import { store } from "./store.js";
import { esc } from "./format.js";
import { figureSVG, figureLegend } from "./zukan/figure.js";
import { renderLive } from "./zukanlive.js";
import { ITEMS, CATEGORIES, LEVELS, READING_ORDER, SIGNAL_ITEM, itemById, searchItems } from "./zukan/items.js";

const FAV_KEY = "zukan:fav";
const READ_KEY = "zukan:read";
const ui = { query: "", level: 0, only: "all", scroll: 0 };

export const DISCLAIMER =
  "図鑑の内容は一般的な解説で、投資助言ではありません。パターンや指標は「上がりやすい・下がりやすい傾向」を示すもので、必ずそうなるわけではありません。";
const TENDENCY = "この形・指標が示すのは「上がりやすい・下がりやすい傾向」です。必ずそうなるわけではありません。";
const SETTINGS_NOTE = "ここに書いた値は一般的によく使われるもので、人や本によって違います。";

const getSet = (key) => new Set(store.get(key, []));
const saveSet = (key, set) => store.set(key, [...set]);
export const isFavorite = (id) => getSet(FAV_KEY).has(id);
export const isRead = (id) => getSet(READ_KEY).has(id);

export function toggleFavorite(id) {
  const set = getSet(FAV_KEY);
  if (set.has(id)) set.delete(id);
  else set.add(id);
  saveSet(FAV_KEY, set);
  return set.has(id);
}

export function setRead(id, value = true) {
  const set = getSet(READ_KEY);
  if (value) set.add(id);
  else set.delete(id);
  saveSet(READ_KEY, set);
}

// 一覧の絞り込み（検索語・難易度・お気に入り／未読）
export function filterItems({ query = "", level = 0, only = "all" } = {}, fav = getSet(FAV_KEY), read = getSet(READ_KEY)) {
  return searchItems(query).filter(
    (it) => (!level || it.level === level) && (only !== "fav" || fav.has(it.id)) && (only !== "unread" || !read.has(it.id)),
  );
}

// 既存の画面から図鑑へ飛ぶリンク（項目がなければ文字だけ返す）
export function zukanHref(id) {
  return itemById(id) ? `#zukan/i/${id}` : null;
}
export function zukanLink(id, text = "図鑑") {
  const href = zukanHref(id);
  return href ? `<a class="zk-link" href="${href}" title="図鑑で見る">${esc(text)}</a>` : "";
}

// サインの名前（データ側のキー）から図鑑へのリンク
export const zukanLinkFor = (key, text = "図鑑") => (SIGNAL_ITEM[key] ? zukanLink(SIGNAL_ITEM[key], text) : "");

const levelBadge = (level) => `<span class="badge zk-lv zk-lv${level}">${LEVELS[level]}</span>`;

function detectBadge(it) {
  return it.detect?.keys?.length ? `<span class="badge good">アプリで検出</span>` : "";
}

function rowHTML(it, fav, read) {
  return `<a class="zk-row${read.has(it.id) ? " read" : ""}" href="#zukan/i/${it.id}">
    <span class="zk-row-main"><b>${esc(it.name)}</b>${read.has(it.id) ? `<span class="zk-read" aria-label="既読">✓</span>` : ""}
      <span class="small muted zk-sum">${esc(it.summary)}</span></span>
    <span class="zk-row-side">${fav.has(it.id) ? `<span class="zk-star on" aria-label="お気に入り">★</span>` : ""}${levelBadge(it.level)}${detectBadge(it)}</span>
  </a>`;
}

function listBodyHTML() {
  const fav = getSet(FAV_KEY), read = getSet(READ_KEY);
  const items = filterItems(ui, fav, read);
  if (!items.length) return `<p class="muted pad">当てはまる項目がありません。</p>`;
  return CATEGORIES.map(([key, title]) => {
    const rows = items.filter((it) => it.cat === key);
    if (!rows.length) return "";
    return `<section class="card zk-cat"><h2>${esc(title)} <span class="small muted">${rows.length}項目</span></h2>
      <div class="zk-list">${rows.map((it) => rowHTML(it, fav, read)).join("")}</div></section>`;
  }).join("");
}

function chip(group, value, text, on) {
  return `<button type="button" class="${on ? "on" : ""}" data-zk-${group}="${value}">${esc(text)}</button>`;
}

export function renderZukan(app) {
  const read = getSet(READ_KEY);
  const done = ITEMS.filter((it) => read.has(it.id)).length;
  const firstDone = READING_ORDER.filter((id) => read.has(id)).length;
  app.innerHTML = `
  <section class="card">
    <h2>テクニカル分析の図鑑</h2>
    <p class="small">チャートの形・ローソク足・指標・考え方を、模式図つきでまとめています。読んだ項目には ✓ が付きます（${done} / ${ITEMS.length} 項目）。</p>
    <div class="actions zk-top-actions">
      <a class="btn" href="#zukan/order">初めての人向けの読む順番（${firstDone} / ${READING_ORDER.length}）</a>
      <a class="btn" href="#zukan/quiz">クイズで確かめる</a>
    </div>
    <p class="small muted">${esc(DISCLAIMER)}</p>
  </section>
  <input type="search" id="zk-q" placeholder="キーワードで探す（例: 三尊、出来高、RSI）" value="${esc(ui.query)}" aria-label="キーワード検索">
  <div class="chips zk-chips">
    ${chip("level", 0, "すべての難易度", ui.level === 0)}${[1, 2, 3].map((l) => chip("level", l, LEVELS[l], ui.level === l)).join("")}
  </div>
  <div class="chips zk-chips">
    ${chip("only", "all", "すべて", ui.only === "all")}${chip("only", "fav", "★ お気に入り", ui.only === "fav")}${chip("only", "unread", "未読だけ", ui.only === "unread")}
  </div>
  <div id="zk-body">${listBodyHTML()}</div>`;
  requestAnimationFrame(() => window.scrollTo(0, ui.scroll));
}

export function renderReadingOrder(app) {
  const read = getSet(READ_KEY);
  const rows = READING_ORDER.map((id, i) => {
    const it = itemById(id);
    return `<li><a href="#zukan/i/${id}"><span class="zk-step">${i + 1}</span><span><b>${esc(it.name)}</b>${
      read.has(id) ? `<span class="zk-read">✓</span>` : ""
    }<br><span class="small muted">${esc(it.summary)}</span></span></a></li>`;
  });
  app.innerHTML = `
  <a class="back" href="#zukan">← 図鑑の一覧</a>
  <section class="card">
    <h2>初めての人向けの読む順番</h2>
    <p class="small">ローソク足の読み方から始めて、トレンド → 支持線・抵抗線 → 移動平均線 → 出来高 → 代表的な形、の順に読むと、後の項目が分かりやすくなります。</p>
    <ol class="zk-order">${rows.join("")}</ol>
  </section>`;
  window.scrollTo(0, 0);
}

function listSection(title, lines, cls = "") {
  if (!lines?.length) return "";
  return `<h3>${esc(title)}</h3><ul class="zk-ul ${cls}">${lines.map((l) => `<li>${esc(l)}</li>`).join("")}</ul>`;
}

function paraSection(title, paras) {
  if (!paras?.length) return "";
  return `<h3>${esc(title)}</h3>${paras.map((p) => `<p>${esc(p)}</p>`).join("")}`;
}

function linkChips(ids) {
  return ids
    .map(itemById)
    .filter(Boolean)
    .map((it) => `<a class="zk-chip" href="#zukan/i/${it.id}">${esc(it.name)}</a>`)
    .join("");
}

// アプリでの扱い（10B で実例・成績を加える）
function appSection(it) {
  const d = it.detect;
  if (d?.keys?.length && d.added) {
    return `<div class="alert info"><b>アプリで自動検出しています（候補の判定には使っていません）</b><small>${esc(d.note ?? "")}</small></div>`;
  }
  if (d?.keys?.length) {
    return `<div class="alert info"><b>アプリで自動検出しています</b><small>${esc(d.note ?? "")}</small></div>`;
  }
  if (d?.part) {
    return `<div class="alert"><b>単独のサインとしては検出していません（判定の一部に使っています）</b><small>${esc(d.note)}</small></div>`;
  }
  return `<div class="alert"><b>アプリでは自動検出していません</b>${d?.note ? `<small>${esc(d.note)}</small>` : ""}</div>`;
}

function figureBlock(fig, caption, title) {
  return `<figure class="zk-fig">${figureSVG(fig, title)}${figureLegend(fig)}${caption ? `<figcaption class="small muted">${esc(caption)}</figcaption>` : ""}</figure>`;
}

export function renderItem(app, id) {
  const it = itemById(id);
  if (!it) {
    app.innerHTML = `<a class="back" href="#zukan">← 図鑑の一覧</a><p class="pad">この項目は見つかりませんでした。</p>`;
    return;
  }
  setRead(id, true);
  const fav = isFavorite(id);
  const same = ITEMS.filter((x) => x.cat === it.cat);
  const pos = same.indexOf(it);
  const prev = same[pos - 1], next = same[pos + 1];
  const catName = CATEGORIES.find(([k]) => k === it.cat)[1];
  const figs = [
    ...(it.fig ? [figureBlock(it.fig, it.figNote, `${it.name}の模式図`)] : []),
    ...(it.figs ?? []).map((f) => `<h4 class="zk-fig-title">${esc(f.title)}</h4>${figureBlock(f.fig, f.note, f.title)}`),
  ];
  app.innerHTML = `
  <a class="back" href="#zukan">← 図鑑の一覧</a>
  <section class="card zk-item">
    <div class="zk-head">
      <div><span class="small muted">${esc(catName)}</span>
        <h2 class="zk-title">${esc(it.name)}</h2>
        ${it.aka?.length ? `<p class="small muted">別名・関連する呼び方: ${esc(it.aka.join("、"))}</p>` : ""}
      </div>
      <button type="button" class="zk-fav${fav ? " on" : ""}" data-zk-fav="${it.id}" aria-pressed="${fav}">${fav ? "★ お気に入り" : "☆ お気に入り"}</button>
    </div>
    <p>${levelBadge(it.level)} ${detectBadge(it)}</p>
    <div class="zk-summary"><span class="small muted">ひとことで言うと</span><br>${esc(it.summary)}</div>
    ${figs.join("")}
    ${paraSection("見方と成り立ち", it.how)}
    ${listSection("買いの合図", it.buy, "zk-buy")}
    ${listSection("売りの合図", it.sell, "zk-sell")}
    ${listSection("成立の条件", it.conds)}
    ${listSection("ダマシと注意点・よくある失敗", it.traps)}
    ${it.settings?.length ? `${listSection("よく使われる設定値", it.settings)}<p class="small muted">${esc(SETTINGS_NOTE)}</p>` : ""}
    ${listSection("相性の良い組み合わせ", it.combo)}
    ${it.links?.length ? `<h3>関連する項目</h3><div class="zk-chipset">${linkChips(it.links)}</div>` : ""}
    <h3>アプリでの扱い</h3>
    ${appSection(it)}
    <div id="zk-live" data-zk-item="${it.id}"></div>
    <p class="small zk-tendency">${esc(TENDENCY)}</p>
    <p class="small muted">${esc(DISCLAIMER)}</p>
    <div class="zk-pager">
      ${prev ? `<a class="btn" href="#zukan/i/${prev.id}">← ${esc(prev.name)}</a>` : "<span></span>"}
      ${next ? `<a class="btn" href="#zukan/i/${next.id}">${esc(next.name)} →</a>` : "<span></span>"}
    </div>
    <p class="small"><button type="button" data-zk-unread="${it.id}">未読に戻す</button></p>
  </section>`;
  window.scrollTo(0, 0);
  renderLive(document.getElementById("zk-live"), it);
}

// クリックと入力の処理（app.js から一度だけ呼ぶ）
export function initZukan(app, route) {
  app.addEventListener("click", (event) => {
    const t = event.target.closest("[data-zk-level],[data-zk-only],[data-zk-fav],[data-zk-unread],[data-zk-market],.zk-row");
    if (!t) return;
    if (t.dataset.zkMarket) {
      store.set("zukan:market", t.dataset.zkMarket);
      const box = document.getElementById("zk-live");
      if (box) renderLive(box, itemById(box.dataset.zkItem));
      return;
    }
    if (t.classList.contains("zk-row")) {
      ui.scroll = window.scrollY;
      return;
    }
    if (t.dataset.zkLevel !== undefined) ui.level = Number(t.dataset.zkLevel);
    else if (t.dataset.zkOnly !== undefined) ui.only = t.dataset.zkOnly;
    else if (t.dataset.zkFav) {
      const on = toggleFavorite(t.dataset.zkFav);
      t.classList.toggle("on", on);
      t.setAttribute("aria-pressed", on);
      t.textContent = on ? "★ お気に入り" : "☆ お気に入り";
      return;
    } else if (t.dataset.zkUnread) {
      setRead(t.dataset.zkUnread, false);
      location.hash = "#zukan";
      return;
    }
    ui.scroll = 0;
    route();
  });
  app.addEventListener("input", (event) => {
    if (event.target.id !== "zk-q") return;
    ui.query = event.target.value;
    document.getElementById("zk-body").innerHTML = listBodyHTML();
  });
}
