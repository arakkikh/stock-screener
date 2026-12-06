// 図鑑の項目ページの「実データとの連動」（フェーズ10B）。
// ・アプリの過去データから見つけた実例（うまくいった例・ダマシ）
// ・今このサインが出ている銘柄（毎日の更新データから）
// ・バックテストの成績（検証結果ページと同じデータ）
import { esc, number, pct, signClass, shortDate } from "./format.js";
import { store } from "./store.js";
import { WARNING, LABEL, PATTERN, PATTERN_SELL } from "./labels.js";
import { figureSVG, figureLegend } from "./zukan/figure.js";
import { exampleFigure, resultText, REFERENCE_RULE } from "./zukan/examples.js";

const MARKET_NAME = { jp: "日本株", us: "米国株" };
const cache = new Map();
async function getJSON(path) {
  if (!cache.has(path)) {
    cache.set(
      path,
      fetch(path, { cache: "no-cache" }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
    );
  }
  return cache.get(path);
}

// 項目 → バックテストの成績の出し方。src: c = 逆張り（signals の key）、m = 順張り
const STATS = {
  vcp: [{ src: "m", key: "breakout", label: "VCP のブレイクアウト（出来高を伴う上抜け）" }],
  "trend-template": [{ src: "m", key: "template", label: "テンプレート合格中の全日" }],
};
const SIGNAL_LABEL = {
  cond2: "買い条件2（25日線からの乖離）", cond3: "買い条件3（−2σ到達）", bb3: "買い条件3（−3σ到達）", cond4: "買い条件4（RCI）",
  bounce: "100日線で反発", divergence: "−2σダイバージェンス", two_white: "上放れ並び赤",
};

function statsRows(item) {
  if (STATS[item.id]) return STATS[item.id];
  return (item.detect?.keys ?? []).map((key) => ({ src: key in PATTERN ? "p" : "c", key, label: SIGNAL_LABEL[key] ?? null }));
}

// ------------------------------------------------------------ 成績

function statCell(st, sell) {
  if (!st) return `<td class="muted">—</td>`;
  const rate = sell ? `下がった割合 ${number(100 - st.win, 0)}%` : `勝率 ${number(st.win, 0)}%`;
  return `<td><span class="num ${signClass(st.mean)}">${pct(st.mean)}</span><br><span class="small">${rate}</span><br><span class="small muted">${number(st.n, 0)}件</span></td>`;
}

export function statsHTML(item, bt, labels = {}, pbt = null) {
  const rows = [];
  for (const r of statsRows(item)) {
    let data = null, base = null, h = null;
    if (r.src === "p") {
      // フェーズ10Cのパターン（scripts/run_pattern_backtest.py の結果）
      data = pbt?.signals?.[r.key];
      base = pbt?.signals?.baseline;
      h = String(pbt?.main_horizon ?? 10);
    } else if (!bt) {
      continue;
    } else if (r.src === "c") {
      data = bt.contrarian?.signals?.[r.key];
      base = bt.contrarian?.signals?.baseline;
      h = String(bt.config?.backtest?.main_horizon ?? 10);
    } else {
      const m = bt.momentum;
      data = r.key === "template" ? m?.template : m?.variants?.find((v) => v.current)?.breakout;
      base = m?.baseline;
      h = "20";
    }
    if (!data) continue;
    rows.push({ label: r.label ?? labels[r.key] ?? LABEL[r.key] ?? item.name, data, base, h, sell: r.key in WARNING || PATTERN_SELL.has(r.key), src: r.src });
  }
  if (!rows.length) return "";
  const p = (rows[0].src === "p" ? pbt : bt).period;
  const head = `<tr><th></th><th>古い8年<br><span class="small">${shortDate(p.start)}〜</span></th><th>直近2年<br><span class="small">${shortDate(p.split)}〜</span></th></tr>`;
  const body = rows
    .map(
      (r) => `<tr class="base"><td>いつ買っても（比較の基準）<br><span class="small muted">${r.h}営業日後</span></td>${statCell(r.base.train.h[r.h])}${statCell(r.base.test.h[r.h])}</tr>
      <tr><td>${esc(r.label)}<br><span class="small muted">${r.h}営業日後</span></td>${statCell(r.data.train.h[r.h], r.sell)}${statCell(r.data.test.h[r.h], r.sell)}</tr>`,
    )
    .join("");
  const sellNote = rows.some((r) => r.sell)
    ? "売りの合図は、合図のあとに「下がった割合」と平均の騰落率を出しています（平均がマイナスなら、合図のとおり下がる傾向）。"
    : "";
  return `<h4 class="zk-sub">バックテストの成績（過去10年）</h4>
    <div class="scroll"><table class="bt">${head}${body}</table></div>
    <p class="small muted">合図の翌営業日の始値で買い、${rows[0].h}営業日後の終値で売った場合の平均騰落率。手数料・税金は含みません。今の構成銘柄だけで検証しているため、成績は実際より良く出ます。${sellNote}
      <a href="#${(bt ?? pbt).market}/bt">検証結果のページ</a></p>`;
}

// ------------------------------------------------------------ 今このサインが出ている銘柄

const LIST_MAX = 12;

export function currentStocks(item, market, base, mom) {
  const keys = item.detect?.keys ?? [];
  const out = [];
  if (base) {
    for (const s of base.stocks) {
      const link = `#${market}/${encodeURIComponent(s.code)}`;
      const hit = [...(s.recent ?? []), ...(s.patterns ?? [])].filter((e) => keys.includes(e.k)).map((e) => e.d).pop();
      if (hit) out.push({ code: s.code, name: s.name, note: shortDate(hit), link });
      else if (keys.some((k) => /^cond[1-4]$/.test(k) && s.conds?.includes(Number(k.slice(4)))))
        out.push({ code: s.code, name: s.name, note: "最新日に点灯", link });
      else if (keys.includes("perfect_order") && s.trend?.perfect_order) out.push({ code: s.code, name: s.name, note: "保有継続ゾーン", link });
    }
  }
  if (mom) {
    for (const s of mom.stocks) {
      const link = `#${market}/m/${encodeURIComponent(s.code)}`;
      if (keys.includes("breakout") && s.vcp?.status === "breakout") out.push({ code: s.code, name: s.name, note: `ブレイクアウト ${shortDate(s.vcp.breakout_date)}`, link });
      else if (keys.includes("vcp") && s.vcp?.status === "forming") out.push({ code: s.code, name: s.name, note: "VCP形成中", link });
      else if (keys.includes("template") && s.passed) out.push({ code: s.code, name: s.name, note: `RS ${s.rs ?? "—"}`, link });
    }
    if (keys.includes("rs")) {
      for (const s of [...mom.stocks].filter((s) => s.rs != null).sort((a, b) => b.rs - a.rs).slice(0, LIST_MAX))
        out.push({ code: s.code, name: s.name, note: `RS ${s.rs}`, link: `#${market}/m/${encodeURIComponent(s.code)}` });
    }
  }
  return out;
}

function currentHTML(item, market, base, mom) {
  const keys = item.detect?.keys ?? [];
  if (!keys.length || keys.includes("health")) return "";
  const list = currentStocks(item, market, base, mom);
  const asOf = base?.as_of ?? mom?.as_of;
  const title = keys.includes("rs") ? "RS が高い銘柄（上位）" : keys.includes("template") ? "8条件すべてに合格している銘柄" : "今このサインが出ている銘柄";
  if (!list.length)
    return `<h4 class="zk-sub">${title}</h4><p class="small muted">${asOf ? `${shortDate(asOf)} 時点で` : ""}該当する銘柄はありません。</p>`;
  const rows = list
    .slice(0, LIST_MAX)
    .map((s) => `<li><a href="${s.link}">${esc(s.name)}<span class="small muted">（${esc(s.code)}）</span></a><span class="small muted">${esc(s.note)}</span></li>`)
    .join("");
  const more = list.length > LIST_MAX ? `<p class="small muted">ほか ${list.length - LIST_MAX} 銘柄</p>` : "";
  return `<h4 class="zk-sub">${title} <span class="small muted">${list.length}銘柄${asOf ? `・${shortDate(asOf)}時点` : ""}</span></h4>
    <ul class="zk-now">${rows}</ul>${more}
    <p class="small muted">直近の営業日に出たサインです。買いを勧めるものではありません。</p>`;
}

// ------------------------------------------------------------ 実例

function exampleCard(ex, horizon, digits) {
  const fig = exampleFigure(ex, { digits });
  return `<figure class="zk-ex">
    ${figureSVG(fig, `${ex.name}の実例`)}${figureLegend(fig)}
    <figcaption><b>${esc(ex.name)}</b><span class="small muted">（${esc(ex.code)}）</span>
      <span class="small">合図 ${ex.date.replaceAll("-", "/")}</span><br>
      <span class="small">${esc(resultText(ex, horizon))}</span></figcaption>
  </figure>`;
}

function examplesHTML(item, data, marketLabel, digits) {
  if (!data) {
    return item.detect?.keys?.length
      ? ""
      : `<p class="small muted">アプリでは自動検出していないため、実例はありません。</p>`;
  }
  const ref = data.kind === "reference";
  const head = ref
    ? `<h4 class="zk-sub">参考例 <span class="small muted">アプリの判定には使っていません</span></h4>
       <p class="small">合図の決め方（この参考例のための一般的なもの）: ${esc(REFERENCE_RULE[data.key] ?? "")}</p>`
    : `<h4 class="zk-sub">実例</h4>`;
  const c = data.counts;
  const countLine = data.graded
    ? `過去10年の${marketLabel}（${data.key === "breakout" ? "順張り" : "逆張り"}の対象銘柄）で ${number(c.total, 0)} 回。下の分け方で、うまくいった ${number(c.good, 0)} 回・ダマシ ${number(c.bad, 0)} 回・どちらでもない ${number(c.flat, 0)} 回。`
    : `過去10年の${marketLabel}で ${number(c.total, 0)} 回。`;
  const rule = data.graded
    ? `<details class="small zk-rule"><summary>「うまくいった例」と「ダマシ」の分け方</summary>
        <p>合図の翌営業日の始値で${(data.good[0] ?? data.bad[0])?.side === "sell" ? "売った" : "買った"}として、${data.horizon}営業日以内に終値が「損切りの目安」（図の赤い点線）を超えて逆に動いたものをダマシ、
        超えずに${data.horizon}営業日後に合図の向きに動いていたものを、うまくいった例としています。損切りの目安は形ごとに決めています（底の安値、窓の端、直近の安値など）。</p>
        <p>実例は成績のよさでは選ばず、新しいものから同じ銘柄が重ならないように選んでいます。この内訳はバックテストの成績とは数え方が違います。</p></details>`
    : "";
  const list = (arr) => arr.map((ex) => exampleCard(ex, data.horizon, digits)).join("") || `<p class="small muted">見つかりませんでした。</p>`;
  const body = data.graded
    ? `<h5 class="zk-ex-head good">うまくいった例</h5>${list(data.good)}<h5 class="zk-ex-head bad">ダマシになった例</h5>${list(data.bad)}`
    : list(data.good);
  return `${head}<p class="small muted">${countLine}</p>${rule}${body}`;
}

// ------------------------------------------------------------ まとめ

export async function renderLive(box, item) {
  const market = store.get("zukan:market", store.get("market", "jp")) === "us" ? "us" : "jp";
  const chips = ["jp", "us"]
    .map((m) => `<button type="button" class="${m === market ? "on" : ""}" data-zk-market="${m}">${MARKET_NAME[m]}</button>`)
    .join("");
  box.innerHTML = `<h3>実際のデータで見る</h3><div class="chips">${chips}</div><p class="small muted">読み込み中…</p>`;
  const keys = item.detect?.keys ?? [];
  const needMom = keys.some((k) => ["vcp", "breakout", "template", "rs"].includes(k));
  const needPattern = keys.some((k) => k in PATTERN);
  const [examples, bt, base, mom, pbt] = await Promise.all([
    getJSON(`data/zukan/${market}/${item.id}.json`),
    keys.length && !needPattern ? getJSON(`data/${market}_backtest.json`) : null,
    keys.length ? getJSON(`data/${market}.json`) : null,
    needMom ? getJSON(`data/${market}_momentum.json`) : null,
    needPattern ? getJSON(`data/${market}_pattern_backtest.json`) : null,
  ]);
  if (box.dataset.zkItem !== item.id) return; // 読み込み中に別の項目へ移った
  const digits = base?.decimals ?? (market === "us" ? 2 : 1);
  const parts = [examplesHTML(item, examples, MARKET_NAME[market], digits), currentHTML(item, market, base, mom), statsHTML(item, bt, SIGNAL_LABEL, pbt)].filter(Boolean);
  box.innerHTML = `<h3>実際のデータで見る</h3><div class="chips">${chips}</div>${parts.join("") || `<p class="small muted">この項目には、表示できる実データがありません。</p>`}`;
}
