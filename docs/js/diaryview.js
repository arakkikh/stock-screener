// 「日記」の画面（フェーズ9B）。一覧（時系列・カレンダー）、取引ごとの日記、日々の日記、検索。
// 書いた内容・気分・画像は、この端末のブラウザ（IndexedDB）にだけ保存する。
import { esc, price, pct, signClass, shortDate, todayISO } from "./format.js";
import { methodsCache, activeMethods, methodName, ruleSummary, hasRules } from "./methods.js";
import { store } from "./store.js";
import * as db from "./db.js";
import { SETTINGS_KEY, capitalJpy } from "./sizing.js";
import { LENGTHS, FORMATS, AMOUNTS, DEFAULT_TEMPLATES, buildConsult, charCount } from "./aiexport.js";
import { diaryConfig, adviceTrades, periodReview, periodRange, shiftPeriod, entryCaution, yenText, DISCLAIMER } from "./advice.js";
import {
  MOODS, HOLDINGS, AS_PLANNED, RULE_KEPT, parseTags, envText, targetOf, pendingReviews, timeline, filterTimeline, monthGrid, shiftMonth,
  skippedMove, getTrade, allTrades, allDailies, getDaily, saveTrade, addNote, deleteNote, saveReview, saveDaily, deleteDaily,
  imagesOf, addImage, deleteImage,
} from "./diary.js";

export const DIARY_NOTICE = `<p class="small muted">日記・気分・メモ・画像は、この端末のこのブラウザの中にだけ保存されます。どこにも送られません。</p>`;

let ctx = null; // { markets, momentum, fx, positions }
let filters = { query: "", code: "", methodId: "", tag: "" };

// ------------------------------------------------------------ 登録画面の「計画」欄（portfolio.js から使う）

const pickHTML = (name, values, selected, labelOf = (v) => v) =>
  `<div class="pick">${values
    .map((v) => `<label><input type="radio" name="${name}" value="${esc(String(v))}" ${String(selected) === String(v) ? "checked" : ""}><span>${esc(labelOf(v))}</span></label>`)
    .join("")}</div>`;

// method … 選んでいる手法。手法に登録があれば、利確・損切り・保有期間の初期値にする
export function planFieldsHTML(method) {
  const r = method?.rules ?? {};
  return `<h3>計画</h3>
    <label for="pl-take">利確の計画</label><input type="text" id="pl-take" value="${esc(r.take || "")}" placeholder="例: 25日線まで戻したら売る">
    <label for="pl-stop">損切りの計画</label><input type="text" id="pl-stop" value="${esc(r.stop || "")}" placeholder="例: 直近安値を割ったら売る">
    <div class="grid2">
      <div id="pl-target-box"><label for="pl-target">利確目標の価格（任意）</label><input type="number" id="pl-target" step="any" inputmode="decimal"></div>
      <div><label for="pl-holding">想定の保有期間</label><input type="text" id="pl-holding" list="pl-holdings" value="${esc(r.holding || "")}" placeholder="選ぶか入力">
        <datalist id="pl-holdings">${HOLDINGS.map((h) => `<option value="${h}">`).join("")}</datalist></div>
    </div>
    <p class="small muted" id="pl-hint">${method && hasRules(method) ? "手法に登録したルールを初期値に入れています。" : ""}</p>
    <label>自信度（1〜5）</label>${pickHTML("pl-confidence", [1, 2, 3, 4, 5], "")}
    <label>そのときの気分</label>${pickHTML("pl-mood", MOODS, "")}
    <label for="pl-tags">タグ（任意・カンマ区切り）</label><input type="text" id="pl-tags" placeholder="例: 半導体, 押し目">
    <p class="small muted">その日の相場環境・市場の状態・点灯していたシグナルは、登録したときに自動で記録します。</p>`;
}

// 手法を選び直したとき、自分で書き換えていない欄だけ手法の初期値に入れ替える
export function applyPlanDefaults(form, method) {
  const r = method?.rules ?? {};
  for (const [id, value] of [["pl-take", r.take], ["pl-stop", r.stop], ["pl-holding", r.holding]]) {
    const input = form.querySelector(`#${id}`);
    if (input && !input.dataset.edited) input.value = value || "";
  }
  const hint = form.querySelector("#pl-hint");
  if (hint) hint.textContent = method && hasRules(method) ? "手法に登録したルールを初期値に入れています。" : "";
}

export function markPlanEdited(event) {
  if (["pl-take", "pl-stop", "pl-holding"].includes(event.target.id)) event.target.dataset.edited = "1";
}

// 計画欄の値。plan は保有・記録（localStorage）へ、journal は日記（IndexedDB）へ入れる
export function readPlan(form) {
  const v = (id) => form.querySelector(`#${id}`)?.value.trim() ?? "";
  const checked = (name) => form.querySelector(`input[name="${name}"]:checked`)?.value ?? "";
  const target = Number(v("pl-target"));
  return {
    plan: { take: v("pl-take"), stop: v("pl-stop"), holding: v("pl-holding"), ...(target > 0 ? { target } : {}) },
    journal: { confidence: checked("pl-confidence") ? Number(checked("pl-confidence")) : null, mood: checked("pl-mood") || null, tags: parseTags(v("pl-tags")) },
  };
}

// 登録した取引の日記（気分・自信度・タグ・環境）を保存する
export async function saveEntryJournal(posId, journal, env) {
  const t = await getTrade(posId);
  await saveTrade({ ...t, ...journal, env });
}

// ------------------------------------------------------------ 共通

const SUBNAV = [["", "一覧"], ["day", "今日の日記"], ["review", "ふりかえり"], ["ai", "AIに相談"]];
function subnavHTML(active) {
  return `<nav class="subnav">${SUBNAV.map(([key, label]) => `<a href="#diary${key ? "/" + key : ""}" class="${active === key ? "on" : ""}">${label}</a>`).join("")}</nav>`;
}

const TYPE_LABEL = { buy: "買い", note: "保有中メモ", sell: "決済", daily: "日々の日記" };

function entryHTML(e) {
  const link = e.posId ? `#diary/t/${encodeURIComponent(e.posId)}` : `#diary/day/${e.date}`;
  const who = e.posId ? `${esc(e.name)}${e.code ? `（${esc(e.code)}）` : ""}` : "相場の感想・見送り";
  const badges = [
    e.posId ? `<span class="badge tag">${esc(methodName(methodsCache(), e.methodId))}</span>` : "",
    e.mood ? `<span class="badge tag">${esc(e.mood)}</span>` : "",
    e.confidence ? `<span class="badge tag">自信 ${e.confidence}</span>` : "",
    e.type === "sell" && !e.reviewed ? `<span class="badge warn">振り返り待ち</span>` : "",
    ...(e.tags ?? []).map((t) => `<span class="badge tag">#${esc(t)}</span>`),
  ].join(" ");
  return `<a class="entry" href="${link}">
    <div class="small muted">${shortDate(e.date)}　${TYPE_LABEL[e.type]}</div>
    <div><strong>${who}</strong> ${badges}</div>
    ${e.text ? `<div class="small clamp">${esc(e.text)}</div>` : ""}
  </a>`;
}

async function loadAll() {
  const [trades, dailies] = await Promise.all([allTrades(), allDailies()]);
  return { trades, dailies };
}

// ------------------------------------------------------------ 一覧

export async function renderDiary(app, context, view = "list", ym = todayISO().slice(0, 7)) {
  ctx = context;
  const { trades, dailies } = await loadAll();
  const positions = ctx.positions;
  const entries = timeline(positions, trades, dailies);
  const pending = pendingReviews(positions, trades);
  const tags = [...new Set(entries.flatMap((e) => e.tags ?? []))].sort();
  const methods = activeMethods(methodsCache());
  const shown = filterTimeline(entries, filters);
  const filtered = filters.query || filters.code || filters.methodId || filters.tag;
  const body = view === "cal" ? calendarHTML(ym, shown) : shown.length ? shown.slice(0, 200).map(entryHTML).join("") : `<p class="small muted">${filtered ? "条件に合う日記はありません。" : "まだ日記がありません。取引を登録するか、「今日の日記」を書くと、ここに並びます。"}</p>`;
  app.innerHTML = `${subnavHTML("")}
    ${pending.length ? `<section class="card"><h2>振り返り待ち（${pending.length}）</h2>
      ${pending.slice(0, 5).map((p) => `<a class="entry" href="#diary/t/${encodeURIComponent(p.id)}"><div class="small muted">${shortDate(p.sell.date)} 決済</div><div><strong>${esc(p.name)}</strong> <span class="badge warn">振り返り待ち</span></div></a>`).join("")}
      ${pending.length > 5 ? `<p class="small muted">ほか ${pending.length - 5} 件</p>` : ""}</section>` : ""}
    <section class="card">
      <div class="seg"><a href="#diary" class="${view === "list" ? "on" : ""}">時系列</a><a href="#diary/cal/${ym}" class="${view === "cal" ? "on" : ""}">カレンダー</a></div>
      <form class="form" id="dy-filter">
        <input type="search" name="query" value="${esc(filters.query)}" placeholder="キーワードで探す">
        <div class="grid2">
          <div><input type="search" name="code" value="${esc(filters.code)}" placeholder="銘柄（名前・コード）"></div>
          <div><select name="methodId"><option value="">手法：すべて</option>${methods.map((m) => `<option value="${esc(m.id)}" ${filters.methodId === m.id ? "selected" : ""}>${esc(m.name)}</option>`).join("")}</select></div>
          ${tags.length ? `<div><select name="tag"><option value="">タグ：すべて</option>${tags.map((t) => `<option ${filters.tag === t ? "selected" : ""}>${esc(t)}</option>`).join("")}</select></div>` : ""}
        </div>
      </form>
      ${filtered ? `<p class="small muted">${shown.length}件　<button type="button" class="link" data-dy="clear">条件を消す</button></p>` : ""}
      <div class="entries">${body}</div>
    </section>
    <div class="actions"><a class="btn primary" href="#diary/day">今日の日記を書く</a><a class="btn" href="#portfolio/manual">対象外の銘柄を手入力で記録</a></div>
    <section class="card">${DIARY_NOTICE}</section>`;
  window.scrollTo(0, 0);
}

function calendarHTML(ym, entries) {
  const weeks = monthGrid(ym, entries);
  const head = ["月", "火", "水", "木", "金", "土", "日"].map((d) => `<th>${d}</th>`).join("");
  const rows = weeks
    .map((w) => `<tr>${w.map((c) => (c ? `<td class="${c.count ? "has" : ""}${c.date === todayISO() ? " today" : ""}"><a href="#diary/on/${c.date}">${c.day}${c.count ? `<i>${c.count}</i>` : ""}</a></td>` : "<td></td>")).join("")}</tr>`)
    .join("");
  const [y, m] = ym.split("-");
  return `<div class="cal-head"><a class="btn" href="#diary/cal/${shiftMonth(ym, -1)}">‹ 前の月</a><strong>${y}年${Number(m)}月</strong><a class="btn" href="#diary/cal/${shiftMonth(ym, 1)}">次の月 ›</a></div>
    <table class="dcal"><tr>${head}</tr>${rows}</table>
    <p class="small muted">数字はその日の日記の件数です。日付を押すと、その日の日記を見られます。</p>`;
}

// その日の日記（カレンダーから）
export async function renderDiaryDay(app, context, date) {
  ctx = context;
  const { trades, dailies } = await loadAll();
  const entries = timeline(ctx.positions, trades, dailies).filter((e) => e.date === date);
  app.innerHTML = `${subnavHTML("x")}
    <a class="btn back" href="#diary/cal/${date.slice(0, 7)}">← カレンダーへ</a>
    <section class="card"><h2>${shortDate(date)} の日記</h2>
      <div class="entries">${entries.length ? entries.map(entryHTML).join("") : `<p class="small muted">この日の日記はありません。</p>`}</div>
      ${entries.some((e) => e.type === "daily") ? "" : `<div class="actions"><a class="btn" href="#diary/day/${date}">この日の日記を書く</a></div>`}
    </section>`;
  window.scrollTo(0, 0);
}

// ------------------------------------------------------------ 取引ごとの日記

async function imagesHTML(owner) {
  const list = await imagesOf(owner);
  const pics = list
    .map((img) => `<figure class="shot"><img alt="添付画像" src="${URL.createObjectURL(new Blob([img.data], { type: img.type }))}">
      <button type="button" data-dy="del-image" data-id="${esc(img.id)}">削除</button></figure>`)
    .join("");
  return `<div class="shots">${pics}</div>
    <label class="btn">画像を添付（チャートのスクショなど）<input type="file" accept="image/*" data-dy="add-image" data-owner="${esc(owner)}" hidden></label>
    <p class="small muted">画像は縮小して保存します（長い辺 1280px まで）。</p>`;
}

export async function renderTradeDiary(app, context, id) {
  ctx = context;
  const pos = ctx.positions.find((p) => p.id === id);
  if (!pos) {
    app.innerHTML = `${subnavHTML("x")}<p class="pad">記録が見つかりません。<a href="#diary">一覧へ</a></p>`;
    return;
  }
  const t = await getTrade(id);
  const cfg = ctx.markets[pos.market]?.config;
  const method = methodsCache().find((m) => m.id === pos.methodId);
  const target = targetOf(pos);
  const plan = pos.plan ?? {};
  const row = (label, value) => (value ? `<tr><td>${label}</td><td>${value}</td></tr>` : "");
  const review = t.review;
  const sell = pos.sell;
  const rules = sell && !sell.noRules
    ? [...Object.entries(sell.violations ?? {}).filter(([, v]) => v).map(([k]) => `違反: ${esc(LABEL_VIOL[k] ?? k)}`), ...(sell.checks ?? []).map((c) => `${c.kept ? "守れた" : "守れなかった"}: ${esc(c.text)}`)]
    : [];
  app.innerHTML = `${subnavHTML("x")}
    <a class="btn back" href="#diary">← 一覧へ</a>
    <section class="card">
      <div class="small muted">${esc(pos.code || "")}　${pos.market === "us" ? "米国株" : "日本株"}${pos.manual ? "　手入力" : ""}</div>
      <h2>${esc(pos.name)}</h2>
      <h3>エントリー前（計画）</h3>
      <table class="kv">
        ${row("手法", `${esc(methodName(methodsCache(), pos.methodId))}<br><span class="small muted">${esc(ruleSummary(method))}</span>`)}
        ${row("買い", `${shortDate(pos.buyDate)}　${price(pos.buyPrice, pos.market)} × ${pos.qty}`)}
        ${row("なぜこの銘柄か", esc(pos.memo?.why || ""))}
        ${row("根拠", esc(pos.memo?.basis || ""))}
        ${row("何が起きたら負けか", esc(pos.memo?.lose || ""))}
        ${row("利確の計画", esc(plan.take || ""))}
        ${row("利確目標", target ? price(target, pos.market) : "")}
        ${row("損切り", [pos.stop > 0 ? price(pos.stop, pos.market) : "", esc(plan.stop || "")].filter(Boolean).join("　"))}
        ${row("想定の保有期間", esc(plan.holding || ""))}
        ${row("自信度", t.confidence ? `${t.confidence} / 5` : "")}
        ${row("そのときの気分", esc(t.mood || ""))}
        ${row("タグ", (t.tags ?? []).map((x) => `#${esc(x)}`).join(" "))}
        ${row("その日の環境", esc(envText(t.env)))}
      </table>
      ${(pos.methodLog ?? []).length ? `<p class="small"><span class="badge warn">手法を途中で変更</span> ${pos.methodLog.map((x) => `${shortDate(x.date)}「${esc(methodName(methodsCache(), x.to))}」へ${x.note ? `：${esc(x.note)}` : ""}`).join("／")}</p>` : ""}
      <details><summary class="small">自信度・気分・タグを直す</summary>
        <form class="form" data-dy-form="plan" data-id="${esc(id)}">
          <label>自信度（1〜5）</label>${pickHTML("confidence", [1, 2, 3, 4, 5], t.confidence ?? "")}
          <label>そのときの気分</label>${pickHTML("mood", MOODS, t.mood ?? "")}
          <label>タグ（カンマ区切り）</label><input type="text" name="tags" value="${esc((t.tags ?? []).join(", "))}">
          <div class="actions"><button type="submit" class="primary">保存</button></div>
        </form>
      </details>
    </section>
    <section class="card">
      <h3>保有中のメモ</h3>
      ${(t.notes ?? []).map((n) => `<div class="note"><div class="small muted">${shortDate(n.date)}</div><div>${esc(n.text)}</div>
        <button type="button" class="link" data-dy="del-note" data-id="${esc(id)}" data-note="${esc(n.id)}">削除</button></div>`).join("") || `<p class="small muted">メモはまだありません。</p>`}
      <form class="form" data-dy-form="note" data-id="${esc(id)}">
        <div class="grid2"><div><label>日付</label><input type="date" name="date" value="${todayISO()}"></div></div>
        <label>メモ</label><textarea name="text" rows="2" placeholder="気づいたこと、考えが変わったことなど"></textarea>
        <div class="actions"><button type="submit">メモを追加</button></div>
      </form>
    </section>
    ${sell ? reviewHTML(pos, t, rules, cfg) : `<section class="card"><p class="small muted">決済を記録すると、ここで振り返りを書けます。</p><a class="btn" href="#portfolio">保有・記録へ</a></section>`}
    <section class="card"><h3>画像</h3>${await imagesHTML(id)}</section>
    <section class="card">${DIARY_NOTICE}</section>`;
  window.scrollTo(0, 0);
}

const LABEL_VIOL = { earnings: "決算をまたいだ", switch: "買った理由と違う理由で売った／持ち続けた", ignoredStop: "損切りラインを過ぎても売らなかった", noMemo: "理由メモなしで買った" };

function reviewHTML(pos, t, rules, cfg) {
  const r = t.review ?? {};
  const sell = pos.sell;
  const ret = (sell.price / pos.buyPrice - 1) * 100;
  return `<section class="card">
    <h3>決済後の振り返り ${r.at ? "" : `<span class="badge warn">振り返り待ち</span>`}</h3>
    <p class="small">${shortDate(sell.date)} に ${price(sell.price, pos.market)} で決済（<span class="${signClass(ret)}">${pct(ret)}</span>）。売った理由: ${esc(sell.reason)}${
      sell.methodHeld === "changed" ? `<br><span class="badge warn">買ったときと違う考え方で持ち続けた</span>` : ""}</p>
    ${sell.noRules ? `<p class="small muted">ルールが登録されていない手法なので、ルールの確認はしていません。</p>` : rules.length ? `<ul class="plain small">${rules.map((x) => `<li>${x}</li>`).join("")}</ul>` : `<p class="small">ルール違反の記録はありません。</p>`}
    <p class="small muted">ルールの確認は「保有・記録」の決済済みの記録で直せます。</p>
    <form class="form" data-dy-form="review" data-id="${esc(pos.id)}">
      <label>計画どおりに売れましたか</label>${pickHTML("asPlanned", Object.keys(AS_PLANNED), r.asPlanned ?? "", (k) => AS_PLANNED[k])}
      <label>売った理由（任意）</label><textarea name="sellWhy" rows="2">${esc(r.sellWhy || "")}</textarea>
      <label>良かった点（任意）</label><textarea name="good" rows="2">${esc(r.good || "")}</textarea>
      <label>改善点（任意）</label><textarea name="improve" rows="2">${esc(r.improve || "")}</textarea>
      <label>次に活かすこと（任意）</label><textarea name="next" rows="2">${esc(r.next ?? sell.note ?? "")}</textarea>
      <label>振り返りのときの気分</label>${pickHTML("mood", MOODS, r.mood ?? "")}
      <div data-dy-errors></div>
      <div class="actions"><button type="submit" class="primary">振り返りを保存</button></div>
    </form>
  </section>`;
}

// ------------------------------------------------------------ 日々の日記

function findStock(market, code) {
  const key = String(code || "").trim().toUpperCase();
  if (!key) return null;
  const base = ctx.markets[market]?.stocks.find((s) => s.code.toUpperCase() === key);
  const mo = ctx.momentum?.[market]?.stocks.find((s) => s.code.toUpperCase() === key);
  return base ?? mo ?? null;
}

function skippedRowHTML(s = {}, i = 0) {
  return `<div class="skip-row" data-skip="${i}">
    <div class="grid2">
      <div><select name="skip-market"><option value="jp" ${s.market !== "us" ? "selected" : ""}>日本株</option><option value="us" ${s.market === "us" ? "selected" : ""}>米国株</option></select></div>
      <div><input type="text" name="skip-code" value="${esc(s.code || s.name || "")}" placeholder="コードか名前"></div>
    </div>
    <input type="text" name="skip-reason" value="${esc(s.reason || "")}" placeholder="見送った理由（任意）">
  </div>`;
}

export async function renderDaily(app, context, date = todayISO()) {
  ctx = context;
  const d = (await getDaily(date)) ?? { id: date, skipped: [] };
  const skipped = d.skipped ?? [];
  const moves = skipped
    .map((s) => {
      const now = s.inUniverse ? findStock(s.market, s.code) : null;
      const mv = now ? skippedMove(s, { close: now.close, date: now.date }) : null;
      return `<li>${esc(s.name || s.code)}${s.code && s.name ? `（${esc(s.code)}）` : ""}${s.reason ? `：${esc(s.reason)}` : ""}<br><span class="small ${mv ? signClass(mv.changePct) : "muted"}">${
        mv ? `書いた日 ${price(mv.from, s.market)} → 今 ${price(mv.now, s.market)}（${pct(mv.changePct)}）` : s.inUniverse ? "今の値段を取れません" : "アプリの対象外のため値動きは出せません"}</span></li>`;
    })
    .join("");
  app.innerHTML = `${subnavHTML(date === todayISO() ? "day" : "x")}
    <section class="card">
      <h2>日々の日記</h2>
      <form class="form" id="dy-daily">
        <div class="grid2"><div><label>日付</label><input type="date" name="date" value="${date}"></div></div>
        <label>今日の気分</label>${pickHTML("mood", MOODS, d.mood ?? "")}
        <label>ルールを守れましたか</label>${pickHTML("ruleKept", Object.keys(RULE_KEPT), d.ruleKept ?? "", (k) => RULE_KEPT[k])}
        <label>相場の感想（任意）</label><textarea name="text" rows="3" placeholder="例: 指数は反発したが、出来高が少ない">${esc(d.text || "")}</textarea>
        <label>見送った銘柄（任意）</label>
        <div id="dy-skips">${(skipped.length ? skipped : [{}]).map(skippedRowHTML).join("")}</div>
        <button type="button" data-dy="add-skip">＋ 見送った銘柄を追加</button>
        <label>タグ（任意・カンマ区切り）</label><input type="text" name="tags" value="${esc((d.tags ?? []).join(", "))}">
        <div data-dy-errors></div>
        <div class="actions"><button type="submit" class="primary">保存</button>${d.updatedAt ? `<button type="button" data-dy="del-daily" data-date="${date}">この日の日記を削除</button>` : ""}</div>
      </form>
    </section>
    ${moves ? `<section class="card"><h3>見送った銘柄のその後</h3><ul class="plain">${moves}</ul><p class="small muted">アプリの対象銘柄だけ、書いた日の終値と最新の終値を比べます。</p></section>` : ""}
    ${d.updatedAt ? `<section class="card"><h3>画像</h3>${await imagesHTML(date)}</section>` : ""}
    <section class="card">${DIARY_NOTICE}</section>`;
  window.scrollTo(0, 0);
}

// ------------------------------------------------------------ ふりかえり（フェーズ9C）

const nameOf = (id) => methodName(methodsCache(), id);

// 見送った銘柄と、今の値段（アプリの対象銘柄だけ）
function skipsWithPrice(dailies) {
  return dailies.flatMap((d) => (d.skipped ?? []).filter((s) => s.inUniverse && s.closeAtNote > 0).map((s) => ({ ...s, now: findStock(s.market, s.code)?.close ?? null })));
}

const ADVICE_LABELS = {
  min_trades: "アドバイスに出す最低件数",
  reliable_trades: "この件数未満は参考値",
  win_rate_gap_pct: "勝率の差がこの%以上で「目立つ」",
  hold_ratio: "負けの保有日数が勝ちのこの倍以上で「損切りの遅れ」",
  early_take_ratio: "利確目標の手前で売った割合がこれ以上で「利益を伸ばせていない」",
  losing_streak: "この回数以上の連敗の直後を見る",
  size_up_ratio: "連敗の直後の買い金額がふだんのこの倍以上で「ロットが増えている」",
  busy_week_trades: "同じ週にこの件数以上買うと「取引が多い週」",
  caution_min_trades: "買う登録のときの注意を出す最低件数",
};

export function patternHTML(p) {
  return `<div class="pattern ${p.tone}">
    <div><strong>${esc(p.title)}</strong>${p.few ? ` <span class="badge tag">参考値</span>` : ""}</div>
    <div class="small">${esc(p.fact)}</div>
    <div class="small">次の一手: ${esc(p.next)}</div>
  </div>`;
}

export async function renderReview(app, context, period = "week", anchor = null) {
  ctx = context;
  const cfg = diaryConfig(ctx.markets.jp.config);
  const a = anchor ?? (period === "month" ? todayISO().slice(0, 7) : todayISO());
  const range = periodRange(period, a);
  const { trades: journals, dailies } = await loadAll();
  const all = adviceTrades(ctx.positions, journals, ctx.fx?.usdjpy ?? null);
  const r = periodReview(all, range, { cfg: cfg.advice, nameOf, dailies, journals, skips: skipsWithPrice(dailies) });
  const base = `#diary/review/${period}`;
  const rows = r.methods
    .map((m) => `<tr><td>${esc(m.name)}${m.few ? ` <span class="badge tag">参考値</span>` : ""}</td><td class="num">${m.n}</td><td class="num">${m.win == null ? "—" : Math.round(m.win) + "%"}</td><td class="num ${signClass(m.pnlJpy)}">${yenText(m.pnlJpy)}</td></tr>`)
    .join("");
  app.innerHTML = `${subnavHTML("review")}
    <section class="card">
      <div class="seg"><a href="#diary/review/week" class="${period === "week" ? "on" : ""}">今週</a><a href="#diary/review/month" class="${period === "month" ? "on" : ""}">今月</a></div>
      <div class="cal-head"><a class="btn" href="${base}/${shiftPeriod(period, a, -1)}">‹ 前</a><strong>${esc(range.label)}</strong><a class="btn" href="${base}/${shiftPeriod(period, a, 1)}">次 ›</a></div>
      <div class="alert info">${esc(DISCLAIMER)}</div>
      <p class="small">この期間: 決済 ${r.total.n}件（勝率 ${r.total.win == null ? "—" : Math.round(r.total.win) + "%"}、損益 <span class="${signClass(r.total.pnlJpy)}">${yenText(r.total.pnlJpy)}</span>）・買い ${r.bought}件・日々の日記 ${r.dailies}日</p>
      ${r.next ? `<div class="next-focus"><span class="small muted">次に意識すること</span><br><strong>${esc(r.next)}</strong>${r.nextFrom === "review" ? `<br><span class="small muted">（振り返りに書いた「次に活かすこと」から）</span>` : ""}</div>` : ""}
    </section>
    <section class="card"><h3>手法別の成績（この期間に決済）</h3>
      ${rows ? `<table class="bt"><tr><th>手法</th><th class="num">件数</th><th class="num">勝率</th><th class="num">損益</th></tr>${rows}</table><p class="small muted">金額は円換算。${cfg.advice.reliable_trades}件未満は参考値です。</p>` : `<p class="small muted">この期間に決済した取引はありません。</p>`}
    </section>
    <section class="card"><h3>ルールの守り方</h3>
      ${r.rules.length ? `<ul class="plain small">${r.rules.map((x) => `<li>${x.kept === x.total ? "守れた" : "崩れた"}：${esc(x.text)}（${x.kept}/${x.total}回）</li>`).join("")}</ul>` : `<p class="small muted">この期間に、チェックリストで確認した決済はありません。</p>`}
      ${r.total.violated ? `<p class="small">ルール違反のあった決済: ${r.total.violated}件</p>` : ""}
      ${r.ruleDays.kept + r.ruleDays.broken ? `<p class="small">日々の日記: 守れた ${r.ruleDays.kept}日・守れなかった ${r.ruleDays.broken}日</p>` : ""}
    </section>
    <section class="card"><h3>目立つパターン（${cfg.advice.max_patterns}つまで）</h3>
      ${r.patterns.length ? r.patterns.map(patternHTML).join("") : `<p class="small muted">まだ目立つパターンはありません。決済が${cfg.advice.min_trades}件以上たまった切り口から出てきます。</p>`}
      <p class="small muted">パターンは、この期間の終わりまでの全部の記録から探しています。</p>
    </section>
    <section class="card"><details><summary class="small">判定の基準（仮置き）</summary>
      <table class="kv small">${Object.entries(ADVICE_LABELS).map(([k, label]) => `<tr><td>${label}</td><td>${esc(String(cfg.advice[k]))}</td></tr>`).join("")}</table>
      <p class="small muted">基準は仮置きです（config/thresholds.yaml の diary）。記録がたまったら見直します。</p></details>
      ${DIARY_NOTICE}</section>`;
  window.scrollTo(0, 0);
}

// 買う登録のときの注意（1行）。portfolio.js の登録画面から呼ぶ
export async function cautionHTML({ methodId, mood, confidence, positions, context }) {
  const cfg = diaryConfig(context?.markets?.jp?.config);
  const trades = adviceTrades(positions, await allTrades(), context?.fx?.usdjpy ?? null);
  const line = entryCaution(trades, { methodId, mood, confidence }, { cfg: cfg.advice, nameOf });
  return line ? `<div class="alert info small">${esc(line)}<br><span class="muted">過去の自分の記録の集計です（基準は仮置き）。投資助言ではありません。</span></div>` : "";
}

// ------------------------------------------------------------ AIに相談（フェーズ9D）
// 相談文を作って画面に全文を出し、コピーするだけ。どこにも送らない（AIのサイトはデータを付けずに開く）

let aiState = null; // 入力中の選択（画面を描き直しても残す）

function presetRange(key) {
  const t = todayISO();
  const [y, m] = t.split("-").map(Number);
  const ym = (yy, mm) => { const d = new Date(Date.UTC(yy, mm - 1, 1)); return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`; };
  const lastDay = (s) => { const [yy, mm] = s.split("-").map(Number); return `${s}-${String(new Date(Date.UTC(yy, mm, 0)).getUTCDate()).padStart(2, "0")}`; };
  if (key === "this-month") return { from: `${t.slice(0, 7)}-01`, to: t };
  if (key === "last-month") { const s = ym(y, m - 1); return { from: `${s}-01`, to: lastDay(s) }; }
  if (key === "3months") return { from: `${ym(y, m - 2)}-01`, to: t };
  if (key === "year") return { from: `${y}-01-01`, to: t };
  return { from: "2000-01-01", to: t };
}
const PRESETS = { "this-month": "今月", "last-month": "先月", "3months": "直近3か月", year: "今年", all: "全期間" };

async function loadTemplates() {
  const saved = await db.getAll("templates").catch(() => []);
  const byId = new Map(saved.map((t) => [t.id, t]));
  const defaults = DEFAULT_TEMPLATES.map((t) => ({ ...t, builtIn: true, ...(byId.get(t.id) ?? {}) }));
  const own = saved.filter((t) => !DEFAULT_TEMPLATES.some((d) => d.id === t.id)).sort((a, b) => (a.at < b.at ? -1 : 1));
  return [...defaults, ...own];
}

function aiOptions(form) {
  const v = (name) => form.querySelector(`[name="${name}"]:checked`)?.value ?? form.elements[name]?.value;
  const methodIds = [...form.querySelectorAll('input[name="ai-method"]')];
  const picked = methodIds.filter((x) => x.checked).map((x) => x.value);
  return {
    preset: v("ai-preset"), from: form.elements["ai-from"].value, to: form.elements["ai-to"].value,
    methodIds: picked.length === methodIds.length ? null : picked,
    length: v("ai-length"), format: v("ai-format"), amounts: v("ai-amounts"),
    templateId: form.elements["ai-template"].value, question: form.elements["ai-question"].value, site: form.elements["ai-site"].value,
  };
}

async function consultText(o) {
  const { trades: journals, dailies } = await loadAll();
  const usdjpy = ctx.fx?.usdjpy ?? null;
  return buildConsult({
    positions: ctx.positions, journals, dailies, methods: methodsCache(), from: o.from, to: o.to, methodIds: o.methodIds,
    length: o.length, format: o.format, amounts: o.amounts, question: o.question, usdjpy,
    capitalJpy: capitalJpy(store.get(SETTINGS_KEY, {}), usdjpy), cfg: diaryConfig(ctx.markets.jp.config).advice,
  });
}

export async function renderAI(app, context) {
  ctx = context;
  const cfg = diaryConfig(ctx.markets.jp.config);
  const templates = await loadTemplates();
  const answers = (await db.getAll("answers").catch(() => [])).sort((a, b) => (a.at < b.at ? 1 : -1));
  const used = new Set(ctx.positions.map((p) => p.methodId ?? "none"));
  const methods = methodsCache().filter((m) => used.has(m.id) || !m.deleted);
  const st = aiState ?? { preset: "this-month", ...presetRange("this-month"), methodIds: null, length: "short", format: "md", amounts: "ratio", templateId: templates[0].id, question: templates[0].text, site: cfg.ai_sites[0].name };
  aiState = st;
  const radios = (name, map, value) => pickHTML(name, Object.keys(map), value, (k) => map[k]);
  const site = cfg.ai_sites.find((x) => x.name === st.site) ?? cfg.ai_sites[0];
  app.innerHTML = `${subnavHTML("ai")}
    <section class="card">
      <h2>AIに相談</h2>
      <p class="small">選んだ期間・手法の日記と成績を、AIのチャットにそのまま貼れる相談文にしてコピーします。アプリからAIへは何も送りません。貼り付けるかどうかは、全文を見てから決めてください。</p>
      <div class="alert info small">相談文は「個別銘柄の売買推奨ではなく、行動と手法の改善について答えて」と頼む形になっています。AIの回答も投資助言ではありません。</div>
      <form class="form" id="ai-form">
        <label>期間</label>${radios("ai-preset", { ...PRESETS, custom: "日付を選ぶ" }, st.preset)}
        <div class="grid2"><div><label>から</label><input type="date" name="ai-from" value="${st.from}"></div><div><label>まで</label><input type="date" name="ai-to" value="${st.to}"></div></div>
        <label>手法</label>
        <div class="pick">${methods.map((m) => `<label><input type="checkbox" name="ai-method" value="${esc(m.id)}" ${!st.methodIds || st.methodIds.includes(m.id) ? "checked" : ""}><span>${esc(m.name)}</span></label>`).join("")}</div>
        <label>長さ</label>${radios("ai-length", LENGTHS, st.length)}
        <label>データの形</label>${radios("ai-format", FORMATS, st.format)}
        <label>金額</label>${radios("ai-amounts", AMOUNTS, st.amounts)}
        <label for="ai-template">質問のテンプレート</label>
        <select name="ai-template" id="ai-template">${templates.map((t) => `<option value="${esc(t.id)}" ${t.id === st.templateId ? "selected" : ""}>${esc(t.name)}</option>`).join("")}</select>
        <textarea name="ai-question" rows="6">${esc(st.question)}</textarea>
        <div class="actions">
          <button type="button" data-ai="save-template">このテンプレートに上書き保存</button>
          <button type="button" data-ai="new-template">新しいテンプレートとして保存</button>
          <button type="button" data-ai="delete-template">${templates.find((t) => t.id === st.templateId)?.builtIn ? "最初の内容に戻す" : "テンプレートを削除"}</button>
        </div>
        <label for="ai-site">相談先</label>
        <select name="ai-site" id="ai-site">${cfg.ai_sites.map((x) => `<option ${x.name === site.name ? "selected" : ""}>${esc(x.name)}</option>`).join("")}</select>
        <p class="small muted">相談先は config/thresholds.yaml の diary.ai_sites で追加・変更できます。</p>
      </form>
    </section>
    <section class="card">
      <h3>送る内容の全文（確認用）</h3>
      <p class="small muted" id="ai-count"></p>
      <textarea id="ai-preview" rows="14" readonly></textarea>
      <div class="actions">
        <button type="button" class="primary" data-ai="copy">全文をコピー</button>
        <a class="btn" id="ai-open" href="${esc(site.url)}" target="_blank" rel="noopener noreferrer">${esc(site.name)}を開く</a>
      </div>
      <p class="small" id="ai-copied" role="status"></p>
      <p class="small muted">${esc(site.name)}を開いたら、入力欄を長押しして「ペースト」してください。開くだけで、データは付けていません。</p>
    </section>
    <section class="card">
      <h3>AIの回答を保存</h3>
      <form class="form" id="ai-answer">
        <div class="grid2">
          <div><label>どのAIの回答か</label><select name="site">${[...cfg.ai_sites.map((x) => x.name), "その他"].map((n) => `<option ${n === site.name ? "selected" : ""}>${esc(n)}</option>`).join("")}</select></div>
          <div><label>日付</label><input type="date" name="date" value="${todayISO()}"></div>
        </div>
        <label>回答（貼り付け）</label><textarea name="text" rows="5"></textarea>
        <div class="actions"><button type="submit" class="primary">日記に保存</button></div>
      </form>
      ${answers.length ? answers.map((a) => `<details class="note"><summary class="small">${shortDate(a.date)}　${esc(a.site)}${a.from ? `（${shortDate(a.from)}〜${shortDate(a.to)}の相談）` : ""}</summary>
        <div class="small prewrap">${esc(a.text)}</div><button type="button" class="link" data-ai="delete-answer" data-id="${esc(a.id)}">削除</button></details>`).join("") : `<p class="small muted">保存した回答はまだありません。</p>`}
    </section>
    <section class="card">${DIARY_NOTICE}</section>`;
  window.scrollTo(0, 0);
  await refreshPreview();
}

async function refreshPreview() {
  const preview = document.getElementById("ai-preview");
  if (!preview || !aiState) return;
  const text = await consultText(aiState);
  preview.value = text;
  const n = charCount(text);
  document.getElementById("ai-count").textContent = `約${n.toLocaleString("ja-JP")}文字${n > 30000 ? "（長いので、AIによっては途中で切れます。期間を短くするか短い版にしてください）" : ""}`;
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.getElementById("ai-preview");
    area.removeAttribute("readonly");
    area.select();
    area.setSelectionRange(0, text.length);
    const ok = document.execCommand?.("copy") ?? false;
    area.setAttribute("readonly", "");
    return ok;
  }
}

function initAI(app, rerender) {
  app.addEventListener("change", async (event) => {
    const form = event.target.closest("#ai-form");
    if (!form) return;
    const name = event.target.name;
    if (name === "ai-preset" && event.target.value !== "custom") {
      const r = presetRange(event.target.value);
      form.elements["ai-from"].value = r.from;
      form.elements["ai-to"].value = r.to;
    }
    if (name === "ai-from" || name === "ai-to") {
      const custom = form.querySelector('input[name="ai-preset"][value="custom"]');
      if (custom) custom.checked = true;
    }
    if (name === "ai-template") {
      const t = (await loadTemplates()).find((x) => x.id === event.target.value);
      if (t) form.elements["ai-question"].value = t.text;
    }
    aiState = aiOptions(form);
    if (name === "ai-site" || name === "ai-template") return rerender();
    document.getElementById("ai-copied").textContent = "";
    refreshPreview();
  });
  app.addEventListener("input", (event) => {
    const form = event.target.closest("#ai-form");
    if (!form || event.target.name !== "ai-question") return;
    aiState = aiOptions(form);
    clearTimeout(form._timer);
    form._timer = setTimeout(refreshPreview, 300);
  });
  app.addEventListener("click", async (event) => {
    const el = event.target.closest("[data-ai]");
    if (!el) return;
    const action = el.dataset.ai;
    const form = document.getElementById("ai-form");
    if (action === "copy") {
      const text = document.getElementById("ai-preview").value;
      const ok = await copyText(text);
      document.getElementById("ai-copied").textContent = ok
        ? `コピーしました（約${charCount(text).toLocaleString("ja-JP")}文字）。「${aiState.site}を開く」から相談先を開き、貼り付けてください。`
        : "コピーできませんでした。上の全文を長押しして選び、コピーしてください。";
    } else if (action === "save-template" || action === "new-template") {
      const o = aiOptions(form);
      const templates = await loadTemplates();
      const current = templates.find((t) => t.id === o.templateId);
      if (!o.question.trim()) return alert("質問を入れてください。");
      if (action === "new-template") {
        const name = prompt("テンプレートの名前", "自分の質問");
        if (!name?.trim()) return;
        const id = `tpl-${Date.now().toString(36)}`;
        await db.put("templates", { id, name: name.trim(), text: o.question, at: new Date().toISOString() });
        aiState = { ...o, templateId: id };
      } else {
        await db.put("templates", { id: current.id, name: current.name, text: o.question, at: new Date().toISOString() });
        aiState = o;
      }
      rerender();
    } else if (action === "delete-template") {
      const o = aiOptions(form);
      const templates = await loadTemplates();
      const current = templates.find((t) => t.id === o.templateId);
      if (!current) return;
      if (!confirm(current.builtIn ? "このテンプレートを最初の内容に戻します。よろしいですか？" : "このテンプレートを削除します。よろしいですか？")) return;
      await db.remove("templates", current.id);
      const fallback = current.builtIn ? DEFAULT_TEMPLATES.find((t) => t.id === current.id) : DEFAULT_TEMPLATES[0];
      aiState = { ...o, templateId: fallback.id, question: fallback.text };
      rerender();
    } else if (action === "delete-answer") {
      if (!confirm("この回答を削除します。よろしいですか？")) return;
      await db.remove("answers", el.dataset.id);
      rerender();
    }
  });
  app.addEventListener("submit", async (event) => {
    if (event.target.id === "ai-form") return event.preventDefault();
    if (event.target.id !== "ai-answer") return;
    event.preventDefault();
    const f = event.target;
    const text = f.elements.text.value.trim();
    if (!text) return alert("回答を貼り付けてください。");
    await db.put("answers", { id: `ans-${Date.now().toString(36)}`, site: f.elements.site.value, date: f.elements.date.value || todayISO(), from: aiState?.from ?? null, to: aiState?.to ?? null, text, at: new Date().toISOString() });
    rerender();
  });
}

// ------------------------------------------------------------ 画像の縮小

async function shrinkImage(file, max = 1280) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.82));
  return { type: "image/jpeg", data: await blob.arrayBuffer() };
}

// ------------------------------------------------------------ 操作

const checkedValue = (form, name) => form.querySelector(`input[name="${name}"]:checked`)?.value ?? "";

export function initDiary(app, rerender) {
  initAI(app, rerender);
  const showErrors = (form, err) => {
    const box = form.querySelector("[data-dy-errors]");
    if (box) box.innerHTML = `<div class="alert danger">${esc(err.message).replace(/\n/g, "<br>")}</div>`;
    else alert(err.message);
  };

  app.addEventListener("input", (event) => {
    const form = event.target.closest("#dy-filter");
    if (!form) return;
    filters = { query: form.elements.query.value, code: form.elements.code.value, methodId: form.elements.methodId.value, tag: form.elements.tag?.value ?? "" };
    clearTimeout(form._timer);
    form._timer = setTimeout(() => {
      const pos = event.target.selectionStart;
      const name = event.target.name;
      rerender().then?.(() => {
        const again = document.querySelector(`#dy-filter [name="${name}"]`);
        if (again && again.type === "search") {
          again.focus();
          try { again.setSelectionRange(pos, pos); } catch {}
        }
      });
    }, 250);
  });

  app.addEventListener("click", async (event) => {
    const el = event.target.closest("[data-dy]");
    if (!el) return;
    const action = el.dataset.dy;
    if (action === "clear") {
      filters = { query: "", code: "", methodId: "", tag: "" };
      rerender();
    } else if (action === "add-skip") {
      const box = document.getElementById("dy-skips");
      box.insertAdjacentHTML("beforeend", skippedRowHTML({}, box.children.length));
    } else if (action === "del-note") {
      if (!confirm("このメモを削除します。よろしいですか？")) return;
      await deleteNote(el.dataset.id, el.dataset.note);
      rerender();
    } else if (action === "del-image") {
      if (!confirm("この画像を削除します。よろしいですか？")) return;
      await deleteImage(el.dataset.id);
      rerender();
    } else if (action === "del-daily") {
      if (!confirm("この日の日記を削除します。元に戻せません。よろしいですか？")) return;
      await deleteDaily(el.dataset.date);
      location.hash = "#diary";
    }
  });

  app.addEventListener("change", async (event) => {
    const el = event.target;
    if (el.dataset.dy !== "add-image" || !el.files?.[0]) return;
    try {
      await addImage(el.dataset.owner, await shrinkImage(el.files[0]));
      rerender();
    } catch (err) {
      alert(`画像を保存できませんでした。${err.message}`);
    } finally {
      el.value = "";
    }
  });

  app.addEventListener("submit", async (event) => {
    const form = event.target;
    if (form.id === "dy-filter") {
      event.preventDefault();
      return;
    }
    const kind = form.dataset.dyForm;
    if (form.id === "dy-daily") {
      event.preventDefault();
      const date = form.elements.date.value;
      const skipped = [...form.querySelectorAll(".skip-row")]
        .map((row) => {
          const market = row.querySelector('[name="skip-market"]').value;
          const input = row.querySelector('[name="skip-code"]').value.trim();
          const reason = row.querySelector('[name="skip-reason"]').value.trim();
          if (!input) return null;
          const s = findStock(market, input);
          return s
            ? { market, code: s.code, name: s.name, reason, closeAtNote: s.close, closeDate: s.date ?? null, inUniverse: true }
            : { market, code: /^[0-9A-Za-z.\-]{1,10}$/.test(input) ? input.toUpperCase() : "", name: /^[0-9A-Za-z.\-]{1,10}$/.test(input) ? "" : input, reason, inUniverse: false };
        })
        .filter(Boolean);
      const old = (await getDaily(date)) ?? {};
      // すでに記録した見送り銘柄は、書いた日の値段を変えない
      for (const s of skipped) {
        const prev = (old.skipped ?? []).find((x) => x.market === s.market && x.code && x.code === s.code);
        if (prev?.closeAtNote) Object.assign(s, { closeAtNote: prev.closeAtNote, closeDate: prev.closeDate });
      }
      try {
        await saveDaily({ ...old, id: date, mood: checkedValue(form, "mood") || null, ruleKept: checkedValue(form, "ruleKept") || null, text: form.elements.text.value.trim(), skipped, tags: parseTags(form.elements.tags.value) });
        location.hash = date === todayISO() ? "#diary/day" : `#diary/day/${date}`;
        rerender();
      } catch (err) {
        showErrors(form, err);
      }
      return;
    }
    if (!kind) return;
    event.preventDefault();
    const id = form.dataset.id;
    try {
      if (kind === "note") {
        await addNote(id, form.elements.date.value, form.elements.text.value);
      } else if (kind === "plan") {
        const t = await getTrade(id);
        const c = checkedValue(form, "confidence");
        await saveTrade({ ...t, confidence: c ? Number(c) : null, mood: checkedValue(form, "mood") || null, tags: parseTags(form.elements.tags.value) });
      } else if (kind === "review") {
        await saveReview(id, {
          asPlanned: checkedValue(form, "asPlanned"),
          sellWhy: form.elements.sellWhy.value.trim(), good: form.elements.good.value.trim(), improve: form.elements.improve.value.trim(),
          next: form.elements.next.value.trim(), mood: checkedValue(form, "mood") || null,
        });
      }
      rerender();
    } catch (err) {
      showErrors(form, err);
    }
  });
}
