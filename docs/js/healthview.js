// 市場の健康状態（ディストリビューションデー／フォロースルーデー）の表示。判定はデータ更新のときに済ませてあり、ここでは表示するだけ。
import { esc, number, pct, shortDate } from "./format.js";
import { zukanLinkFor } from "./zukanview.js";

export const HEALTH_LABEL = { uptrend: "上昇", pressure: "圧力", correction: "調整", rally: "反発（FTD待ち）" };
const FROM_CODE = { u: "uptrend", p: "pressure", c: "correction", r: "rally" };
const DISCLAIMER = `<p class="small muted">判定は一般的な定義をもとにした機械的な目安で、基準は仮置きです。投資助言ではありません。</p>`;

const cache = {};
export const setHealth = (market, data) => (cache[market] = data);
export const getHealth = (market) => cache[market] ?? null;

// 健康状態別のバックテストの結果（エントリー候補の補足に数字を出すため）
const studies = {};
export const setHealthStudy = (market, data) => (studies[market] = data);
export const getHealthStudy = (market) => studies[market] ?? null;

// 補足を出す状態（検証で、エントリー候補の成績が良かった局面）
export const SUPPLEMENT_STATES = ["correction", "rally"];

// 逆張りのエントリー候補に付ける補足。基準の指数（先頭）が調整・反発のときだけ返す（それ以外は null）。
// 候補の判定には使わない。
export function entrySupplement(market) {
  const x = getHealth(market)?.indices?.[0];
  if (!x || !SUPPLEMENT_STATES.includes(x.state)) return null;
  const t = getHealthStudy(market)?.contrarian?.entry_trades;
  const any = t?.any?.all, part = t?.corr_rally?.all;
  const evidence = any && part
    ? `過去10年の検証では、出口ルールどおりに売買した1回あたりの平均が、いつでも買った場合の ${pct(any.mean)} に対し、調整・反発のときは ${pct(part.mean)}（${part.n.toLocaleString("ja-JP")}回）でした。`
    : "過去10年の検証では、この局面のエントリー候補の成績が良い傾向がありました。";
  return {
    short: "調整・反発中の候補",
    title: `市場の補足：${x.name}が「${HEALTH_LABEL[x.state]}」`,
    text: `${evidence}候補の判定には使っていません。過去の成績は将来を保証しません。`,
  };
}

function reason(x, c) {
  const ftd = x.last_ftd ? `直近のFTD ${shortDate(x.last_ftd)}` : "FTDはまだありません";
  switch (x.state) {
    case "uptrend":
    case "pressure":
      return `有効なDD ${x.dd_active}日（${c.pressure_dd}日以上で「圧力」）・高値から ${pct(x.drawdown, 1)}・${ftd}`;
    case "correction":
      return `調整中。安値を割らずに前日より上げて終われば「反発1日目」になります。${ftd}`;
    case "rally":
      return `反発 <b>${x.rally_day}日目</b>。${c.ftd_min_day}日目以降に前日比 +${c.ftd_gain_pct}%以上・出来高増で FTD（反発中に安値を割ると数え直し）`;
    default:
      return "";
  }
}

// 一覧の上に置くカード（指数ごとの状態と根拠）
export function healthCardHTML(d, market) {
  if (!d?.indices?.length) return "";
  const c = d.config;
  const rows = d.indices
    .map((x) => `<div class="health-row">
      <div class="health-head"><b>${esc(x.name)}</b>
        <span class="hl-badge hl-${x.state}">${HEALTH_LABEL[x.state]}</span>
        <span class="small muted">${shortDate(x.since)}から（${shortDate(x.date)}時点）</span>
        ${x.ftd_today ? `<span class="badge good">今日 FTD</span>` : ""}</div>
      <div class="small">${reason(x, c)}</div>
      ${x.dd_recent?.length && x.state !== "correction" && x.state !== "rally" ? `<div class="small muted">有効なDDの日: ${x.dd_recent.map(shortDate).join("・")}</div>` : ""}
      ${x.note ? `<div class="small muted">※ ${esc(x.note)}</div>` : ""}
    </div>`)
    .join("");
  return `<section class="card">
    <h2>市場の健康状態${zukanLinkFor("health")}</h2>
    ${rows}
    <p class="small"><a href="#${market}/h">2000年からの履歴を見る</a></p>
    <p class="small muted">DD（売りの日）: 前日比 −${c.dd_drop_pct}%以上の下落で出来高が前日より多い日。${c.dd_expire_days}営業日か、その日から +${c.dd_expire_gain_pct}% で消えます。
      調整: DD ${c.correction_dd}日以上で高値から −${c.correction_dd_drawdown_pct}%、または高値から −${c.correction_drawdown_pct}%。</p>
    ${DISCLAIMER}
  </section>`;
}

// ------------------------------------------------------------ 履歴画面

const PERIODS = [
  ["1y", "1年"], ["5y", "5年"], ["all", "全期間"],
  ["2008", "2008年"], ["2020", "2020年"], ["2022", "2022年"],
];
const WINDOWS = { 2008: ["2008-01-01", "2009-06-30"], 2020: ["2020-01-01", "2020-12-31"], 2022: ["2022-01-01", "2023-03-31"] };
const ui = { key: null, period: "1y" };

function windowOf(h, period) {
  const last = h.t[h.t.length - 1];
  if (WINDOWS[period]) return WINDOWS[period];
  if (period === "all") return [h.t[0], last];
  const years = period === "5y" ? 5 : 1;
  const d = new Date(last + "T00:00:00");
  d.setFullYear(d.getFullYear() - years);
  return [d.toISOString().slice(0, 10), last];
}

const W = 340, PRICE_H = 150, BAND_H = 12, PAD = 4;

function chartSVG(h, from, to) {
  const idx = [];
  for (let i = 0; i < h.t.length; i++) if (h.t[i] >= from && h.t[i] <= to) idx.push(i);
  if (idx.length < 2) return { svg: "", idx };
  const vals = idx.map((i) => h.c[i]);
  const log = idx.length > 600; // 長い期間は対数目盛り（値動きの割合が比べやすい）
  const f = (v) => (log ? Math.log(v) : v);
  const lo = Math.min(...vals.map(f)), hi = Math.max(...vals.map(f));
  const x = (k) => PAD + (k / (idx.length - 1)) * (W - PAD * 2);
  const y = (v) => PAD + (1 - (f(v) - lo) / (hi - lo || 1)) * (PRICE_H - PAD * 2);
  const path = idx.map((i, k) => `${k ? "L" : "M"}${x(k).toFixed(1)},${y(h.c[i]).toFixed(1)}`).join("");
  // 状態の帯。長い期間は細かすぎて読めないので、約2日分の幅ごとに「いちばん多かった状態」で塗る
  const codes = idx.map((i) => h.s[i]);
  const buckets = idx.length > 600 ? 160 : idx.length;
  const per = codes.length / buckets;
  const colored = [];
  for (let b = 0; b < buckets; b++) {
    const part = codes.slice(Math.floor(b * per), Math.max(Math.floor((b + 1) * per), Math.floor(b * per) + 1));
    const count = {};
    for (const c of part) count[c] = (count[c] ?? 0) + 1;
    colored.push(Object.entries(count).sort((a, z) => z[1] - a[1])[0][0]);
  }
  const bx = (b) => PAD + (b / buckets) * (W - PAD * 2);
  let band = "", start = 0;
  for (let b = 1; b <= buckets; b++) {
    if (b === buckets || colored[b] !== colored[start]) {
      band += `<rect x="${bx(start).toFixed(1)}" y="${PRICE_H + 2}" width="${Math.max(0.6, bx(b) - bx(start)).toFixed(1)}" height="${BAND_H}" class="hl-${FROM_CODE[colored[start]]}"/>`;
      start = b;
    }
  }
  // DD・FTD の印（期間が長いと重なるので、1年半以内のときだけ）
  let marks = "";
  if (idx.length <= 400) {
    const pos = new Map(idx.map((i, k) => [i, k]));
    for (const i of h.dd) if (pos.has(i)) marks += `<line x1="${x(pos.get(i)).toFixed(1)}" x2="${x(pos.get(i)).toFixed(1)}" y1="${(y(h.c[i]) + 3).toFixed(1)}" y2="${(y(h.c[i]) + 9).toFixed(1)}" class="dd-mark"/>`;
    for (const i of h.ftd) if (pos.has(i)) {
      const cx = x(pos.get(i)), cy = y(h.c[i]) + 12;
      marks += `<path d="M${cx.toFixed(1)},${(cy - 5).toFixed(1)}L${(cx - 4).toFixed(1)},${(cy + 2).toFixed(1)}L${(cx + 4).toFixed(1)},${(cy + 2).toFixed(1)}Z" class="ftd-mark"/>`;
    }
  }
  const svg = `<svg viewBox="0 0 ${W} ${PRICE_H + BAND_H + 4}" class="health-chart" role="img" aria-label="指数と市場の状態">
    <path d="${path}" class="line"/>${marks}${band}</svg>`;
  return { svg, idx, log };
}

function transitions(h, idx) {
  const out = [];
  for (let k = 1; k < idx.length; k++) {
    const i = idx[k];
    if (h.s[i] !== h.s[i - 1]) out.push({ d: h.t[i], from: FROM_CODE[h.s[i - 1]], to: FROM_CODE[h.s[i]], ftd: h.ftd.includes(i) });
  }
  return out;
}

export function renderHealthHistory(app, market, summary, histories) {
  const indices = summary?.indices ?? [];
  if (!indices.length) {
    app.innerHTML = `<p class="pad">市場の健康状態のデータがまだありません。次のデータ更新のあとに表示されます。</p>`;
    return;
  }
  if (!indices.some((x) => x.key === ui.key)) ui.key = indices[0].key;
  const x = indices.find((i) => i.key === ui.key);
  const h = histories[ui.key];
  const [from, to] = h ? windowOf(h, ui.period) : [null, null];
  const chart = h ? chartSVG(h, from, to) : { svg: "", idx: [] };
  const counts = {};
  for (const i of chart.idx) counts[h.s[i]] = (counts[h.s[i]] ?? 0) + 1;
  const share = Object.entries(FROM_CODE)
    .map(([code, st]) => `<span><i class="hl-key hl-${st}"></i>${HEALTH_LABEL[st]} ${chart.idx.length ? Math.round(((counts[code] ?? 0) / chart.idx.length) * 100) : 0}%</span>`)
    .join("");
  const ddN = h ? h.dd.filter((i) => h.t[i] >= from && h.t[i] <= to).length : 0;
  const ftdN = h ? h.ftd.filter((i) => h.t[i] >= from && h.t[i] <= to).length : 0;
  const changes = chart.idx.length ? transitions(h, chart.idx).reverse().slice(0, 20) : [];
  app.innerHTML = `
    <a class="btn back" href="#${market}">← 一覧へ戻る</a>
    <section class="card">
      <h2>市場の健康状態の履歴</h2>
      <div class="chips">${indices.map((i) => `<button type="button" data-hl-key="${i.key}" class="${i.key === ui.key ? "on" : ""}">${esc(i.name)}</button>`).join("")}</div>
      <div class="chips">${PERIODS.map(([k, label]) => `<button type="button" data-hl-period="${k}" class="${k === ui.period ? "on" : ""}">${label}</button>`).join("")}</div>
      ${x.note ? `<p class="small muted">※ ${esc(x.note)}</p>` : ""}
      ${chart.svg
        ? `${chart.svg}
          <div class="mini-legend">${share}</div>
          <p class="small muted">${shortDate(from)}〜${shortDate(to)}（${from.slice(0, 4)}〜${to.slice(0, 4)}年）${chart.log ? "・対数目盛り" : ""}。この期間の DD ${ddN}回・FTD ${ftdN}回。
            ${chart.idx.length <= 400 ? "線の下の赤い短い線が DD、緑の三角が FTD です。" : "DD と FTD の印は、1年など短い期間を選ぶと表示されます。"}
            ${chart.idx.length > 600 ? "下の帯は、短い区間ごとにいちばん多かった状態で塗っています（割合はすべての日で計算）。" : ""}</p>`
        : `<p class="small muted">この期間のデータはありません（${esc(x.name)}は ${x.start.replaceAll("-", "/")} から）。</p>`}
    </section>
    ${changes.length ? `<section class="card"><h2>状態の変化（新しい順・最大20件）</h2>
      <table class="kv">${changes.map((c) => `<tr><td>${c.d}</td><td>${HEALTH_LABEL[c.from]} → <b>${HEALTH_LABEL[c.to]}</b>${c.ftd ? `<br><span class="small">FTD</span>` : ""}</td></tr>`).join("")}</table></section>` : ""}
    <section class="card">
      <p class="small muted">状態: <b>上昇</b> FTD のあと DD が少ない ／ <b>圧力</b> 上昇中に DD が${summary.config.pressure_dd}日以上 ／ <b>調整</b> さらに崩れた ／ <b>反発</b> 調整中に反発が始まり FTD を待っている。
        各日の判定はその日までのデータだけで行っています。指数の値と出来高は Yahoo Finance から取得しています。</p>
      ${DISCLAIMER}
    </section>`;
  window.scrollTo(0, 0);
}

export function initHealth(app, rerender) {
  app.addEventListener("click", (event) => {
    const key = event.target.closest("[data-hl-key]");
    const period = event.target.closest("[data-hl-period]");
    if (!key && !period) return;
    if (key) ui.key = key.dataset.hlKey;
    if (period) ui.period = period.dataset.hlPeriod;
    rerender();
  });
}
