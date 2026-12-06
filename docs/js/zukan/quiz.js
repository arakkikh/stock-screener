// 図鑑のクイズ（フェーズ10D）の問題づくりと記録の計算。画面は quizview.js。
// 記録（正誤の履歴）は、この端末のブラウザの中にだけ保存する。
import { ITEMS, itemById } from "./items.js";

export const QUIZ_KEY = "zukan:quiz";
export const LOG_MAX = 1000; // 保存する回答の最大件数（古いものから消す）

export const TYPES = {
  name: "形の名前当て",
  side: "買い・売りの判断",
  trap: "注意点の見分け",
  summary: "説明から当てる",
  chart: "実際のチャート：この形は？",
  after: "実際のチャート：このあとどうなった？",
};
export const CHART_TYPES = ["chart", "after"];

// ------------------------------------------------------------ 乱数（同じ種なら同じ問題になる。テスト用）

export function makeRng(seed = Date.now()) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function shuffle(list, rng) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

const pick = (list, rng) => list[Math.floor(rng() * list.length)];

// ------------------------------------------------------------ 項目の性質

// 一般的に買いの合図か売りの合図か（片方だけ書いてある項目だけ。両方ある・どちらもない項目は null）
export function sideOf(item) {
  const buy = (item.buy ?? []).length > 0, sell = (item.sell ?? []).length > 0;
  return buy && !sell ? "buy" : sell && !buy ? "sell" : null;
}

// 模式図から、答えが分かってしまう文字（左肩・旗ざお・RSI など）を消す
export function bareFigure(fig) {
  if (!fig) return fig;
  const noLabel = (list) => (list ?? []).map((x) => ({ ...x, label: "" }));
  return {
    ...fig,
    text: [],
    zone: noLabel(fig.zone),
    hl: noLabel(fig.hl),
    seg: noLabel(fig.seg),
    ma: noLabel(fig.ma),
    mark: noLabel(fig.mark),
    sub: fig.sub ? { ...fig.sub, label: "", lines: noLabel(fig.sub.lines), mark: noLabel(fig.sub.mark), levels: fig.sub.levels } : undefined,
  };
}

// 文章どうしが似ているか（同じ6文字の並びがあれば「似ている」）。紛らわしい選択肢を避けるため
function similar(a, b, n = 6) {
  for (let i = 0; i + n <= a.length; i++) if (b.includes(a.slice(i, i + n))) return true;
  return false;
}

// 正解以外の選択肢（項目）を選ぶ。同じカテゴリから優先し、関連する項目と紛らわしいものは避ける
export function distractors(item, n, rng, { pool = ITEMS, avoid = () => false } = {}) {
  const ok = (x) => x.id !== item.id && x.name !== item.name && !(item.links ?? []).includes(x.id) && !avoid(x);
  const same = shuffle(pool.filter((x) => x.cat === item.cat && ok(x)), rng);
  const other = shuffle(pool.filter((x) => x.cat !== item.cat && ok(x)), rng);
  return [...same, ...other].slice(0, n);
}

function withChoices(q, correct, others, rng) {
  const choices = shuffle([correct, ...others], rng);
  return { ...q, choices, answer: choices.indexOf(correct) };
}

// ------------------------------------------------------------ 図鑑から作る問題

export const NAME_CATS = ["reversal", "continuation", "candle", "ma"];

export function questionName(item, rng) {
  const others = distractors(item, 3, rng, { pool: ITEMS.filter((x) => NAME_CATS.includes(x.cat) && x.fig) });
  return withChoices(
    { type: "name", item: item.id, prompt: "この模式図の形は、次のどれ？", fig: bareFigure(item.fig), explain: item.summary },
    item.name, others.map((x) => x.name), rng,
  );
}

export function questionSide(item, rng) {
  const side = sideOf(item);
  const choices = ["買いの合図", "売りの合図"];
  const answer = side === "buy" ? 0 : 1;
  const why = (side === "buy" ? item.buy : item.sell)?.[0] ?? "";
  void rng;
  return {
    type: "side", item: item.id, prompt: `「${item.name}」は、一般的には買いの合図と売りの合図のどちら？`,
    choices, answer, explain: `${item.summary}${why ? `（合図の例: ${why}）` : ""}`,
  };
}

export function questionTrap(item, rng) {
  const trap = pick(item.traps, rng);
  const others = distractors(item, 3, rng, { avoid: (x) => (x.traps ?? []).some((t) => similar(trap, t)) || similar(trap, x.summary) });
  return withChoices(
    { type: "trap", item: item.id, prompt: `次の注意点（ダマシ・よくある失敗）は、どの項目のもの？\n「${trap}」`, explain: item.summary },
    item.name, others.map((x) => x.name), rng,
  );
}

// 説明の中の項目名（と別名）は伏せる
export function maskName(text, item) {
  let out = text;
  for (const name of [item.name, ...(item.aka ?? [])].filter((n) => n.length >= 2).sort((a, b) => b.length - a.length)) {
    out = out.split(name).join("〇〇");
  }
  return out;
}

export function questionSummary(item, rng) {
  const others = distractors(item, 3, rng);
  return withChoices(
    { type: "summary", item: item.id, prompt: `次の説明に当てはまるのはどれ？\n「${maskName(item.summary, item)}」`, explain: item.how?.[0] ?? item.summary },
    item.name, others.map((x) => x.name), rng,
  );
}

// ------------------------------------------------------------ 実際のチャートから作る問題（ex = 図鑑の実例 1件）

// 実例のチャートで、上がったか下がったか（合図の向きと結果から）
export function movedUp(ex) {
  return (ex.side === "buy" && ex.result === "good") || (ex.side === "sell" && ex.result === "bad");
}

export function questionChart(item, ex, rng, chartItems) {
  const pool = chartItems.map(itemById).filter(Boolean);
  const others = distractors(item, 3, rng, { pool });
  return withChoices(
    { type: "chart", item: item.id, ex, prompt: "印の日に完成した形（色を付けた範囲）は、次のどれ？", explain: item.summary },
    item.name, others.map((x) => x.name), rng,
  );
}

export function questionAfter(item, ex) {
  return {
    type: "after", item: item.id, ex,
    prompt: `「${item.name}」の合図が出ました（▲▼の日）。このあと、どうなった？`,
    choices: [
      ex.side === "sell" ? "下がった（合図どおり）" : "上がった（合図どおり）",
      ex.side === "sell" ? "上がった（損切りの目安を超えた）" : "下がった（損切りの目安を割った）",
    ],
    answer: ex.result === "good" ? 0 : 1, // 合図どおりに動いたら「うまくいった例」
    explain: "合図はあくまで「傾向」です。同じ形でも、うまくいく場合とダマシになる場合があります。",
  };
}

// その項目で作れる問題の種類（実例がある項目は、実際のチャートの問題も作れる）
export function typesFor(item, hasExamples = false) {
  const out = ["summary", "trap"];
  if (NAME_CATS.includes(item.cat) && item.fig) out.push("name");
  if (sideOf(item)) out.push("side");
  if (hasExamples) out.push("chart", "after");
  return out;
}

// ------------------------------------------------------------ 出題の計画

// 1回分の出題の計画（問題の種類と項目）を作る。chartItems = 実例のある項目の id。
// review = true なら苦手な項目から出す。項目がそろわなければ、出せる分だけにする
export function planSession({ count = 10, review = false, log = [], chartItems = [], rng = makeRng() } = {}) {
  const pool = review ? weakItems(log).map((w) => itemById(w.id)).filter(Boolean) : ITEMS;
  if (!pool.length) return [];
  const plan = [];
  const order = shuffle(pool, rng);
  for (let k = 0; plan.length < count && k < count * 3; k++) {
    const item = order[k % order.length];
    const types = typesFor(item, chartItems.includes(item.id));
    // 実際のチャートの問題は、全体の3割くらいにする
    const chartOk = types.some((t) => CHART_TYPES.includes(t)) && rng() < 0.5;
    const candidates = types.filter((t) => (chartOk ? CHART_TYPES.includes(t) : !CHART_TYPES.includes(t)));
    const type = pick(candidates.length ? candidates : types, rng);
    if (!review && plan.some((p) => p.item === item.id && p.type === type)) continue;
    plan.push({ type, item: item.id });
  }
  return plan;
}

// ------------------------------------------------------------ 記録

export function recordAnswer(log, { item, type, ok, at = new Date().toISOString() }) {
  return [...log, { item, type, ok: Boolean(ok), at }].slice(-LOG_MAX);
}

export function summarizeLog(log) {
  const n = log.length, ok = log.filter((r) => r.ok).length;
  const byType = {};
  for (const r of log) {
    byType[r.type] ??= { n: 0, ok: 0 };
    byType[r.type].n++;
    if (r.ok) byType[r.type].ok++;
  }
  return { n, ok, rate: n ? Math.round((ok / n) * 100) : null, byType };
}

// 項目ごとの成績
export function itemStats(log) {
  const out = {};
  for (const r of log) {
    const s = (out[r.item] ??= { id: r.item, n: 0, ok: 0, last: null, lastAt: null, streak: 0 });
    s.n++;
    if (r.ok) s.ok++;
    s.last = r.ok;
    s.lastAt = r.at;
    s.streak = r.ok ? s.streak + 1 : 0;
  }
  return out;
}

// 苦手な項目: 最後に間違えた、または正答率が6割未満のもの（2回続けて正解したら外れる）。苦手な順に並べる
export function weakItems(log, { rate = 0.6 } = {}) {
  return Object.values(itemStats(log))
    .filter((s) => s.streak < 2 && (s.last === false || s.ok / s.n < rate))
    .sort((a, b) => a.ok / a.n - b.ok / b.n || b.n - a.n)
    .map((s) => ({ ...s, rate: Math.round((s.ok / s.n) * 100) }));
}
