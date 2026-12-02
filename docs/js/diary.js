// トレード日記（フェーズ9B）。取引ごとの日記・日々の日記・画像。
// 計算の部分は画面に依存しない（tests/js でテストする）。保存先はブラウザ内の IndexedDB（db.js）だけ。
import * as db from "./db.js";
import { LABEL } from "./labels.js";
import { REGIME_LABEL } from "./regime.js";
import { HEALTH_LABEL } from "./healthview.js";

export const MOODS = ["落ち着き", "焦り", "欲", "不安", "退屈", "興奮", "迷い"];
export const HOLDINGS = ["数日", "1〜2週間", "1〜3か月", "半年以上"];
export const AS_PLANNED = { yes: "はい", partial: "一部", no: "いいえ" };
export const RULE_KEPT = { yes: "守れた", no: "守れなかった", none: "取引なし" };
export const ASSET_TYPES = { stock: "個別株", etf: "ETF", fund: "投資信託", other: "その他" };

// ------------------------------------------------------------ 計算（画面に依存しない）

// 「a, b、c」のような入力をタグの一覧にする
export function parseTags(text) {
  return [...new Set(String(text || "").split(/[,、，\s]+/).map((x) => x.replace(/^#/, "").trim()).filter(Boolean))].slice(0, 10);
}

// その日の相場環境・市場の状態・点灯していたシグナルを記録用にまとめる。取れないものは空にする。
//   regime … data/{市場}_regime.json、health … data/{市場}_health.json
//   stock  … 逆張りの銘柄データ、momentum … 順張りの銘柄データ（対象外なら null）
export function envSnapshot({ date, regime = null, health = null, stock = null, momentum = null }) {
  const r = regime?.latest;
  const signals = [];
  if (stock) {
    for (const n of stock.conds ?? []) signals.push(`条件${n}`);
    if (stock.entry) signals.push(LABEL.entry);
    if (stock.bounce) signals.push(LABEL.bounce);
    if (stock.divergence) signals.push(LABEL.divergence);
    for (const k of stock.reversal ?? []) signals.push(LABEL[k] ?? k);
    for (const k of stock.warnings ?? []) signals.push(`警戒: ${LABEL[k] ?? k}`);
  }
  if (momentum) {
    signals.push(momentum.passed ? "トレンドテンプレート合格" : `トレンドテンプレート ${momentum.count ?? 0}/8`);
    if (momentum.rs != null) signals.push(`RS ${momentum.rs}`);
    if (momentum.vcp) signals.push(momentum.vcp.status === "breakout" ? "VCP ブレイクアウト" : "VCP");
  }
  return {
    date,
    regime: r ? { key: r.regime, label: REGIME_LABEL[r.regime] ?? r.regime, asOf: r.date } : null,
    health: (health?.indices ?? []).map((x) => ({ name: x.name, state: x.state, label: HEALTH_LABEL[x.state] ?? x.state })),
    signals,
    inUniverse: Boolean(stock || momentum),
  };
}

// 環境の1行表示
export function envText(env) {
  if (!env) return "記録なし";
  const parts = [];
  if (env.regime) parts.push(`相場環境: ${env.regime.label}`);
  if (env.health?.length) parts.push(`市場の状態: ${env.health.map((h) => `${h.name} ${h.label}`).join("・")}`);
  parts.push(env.signals?.length ? `シグナル: ${env.signals.join("・")}` : env.inUniverse ? "シグナル: なし" : "シグナル: アプリの対象外");
  return parts.join("／");
}

// 利確目標の価格（条件1は登録時の利確水準、それ以外は計画で入れた価格）
export const targetOf = (pos) => (pos.reason === "c1" && pos.target > 0 ? pos.target : pos.plan?.target > 0 ? pos.plan.target : null);

// 振り返りがまだの決済済み取引（新しい順）
export function pendingReviews(positions, trades) {
  const done = new Set(trades.filter((t) => t.review?.at).map((t) => t.id));
  return positions.filter((p) => p.sell && !done.has(p.id)).sort((a, b) => cmp(b.sell.date, a.sell.date));
}

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

// 日記の一覧（時系列）。取引の買い・保有中メモ・決済と、日々の日記を1つの並びにする
//   positions … 保有・記録、trades … 取引の日記、dailies … 日々の日記
export function timeline(positions, trades, dailies) {
  const byId = new Map(trades.map((t) => [t.id, t]));
  const out = [];
  for (const p of positions) {
    const t = byId.get(p.id) || {};
    const base = { posId: p.id, code: p.code || "", name: p.name, market: p.market, methodId: p.methodId ?? null, tags: t.tags ?? [] };
    const memo = [p.memo?.why, p.memo?.basis, p.memo?.lose, p.plan?.take, p.plan?.stop].filter(Boolean).join(" ");
    out.push({ ...base, type: "buy", date: p.buyDate, text: memo, mood: t.mood ?? null, confidence: t.confidence ?? null });
    for (const n of t.notes ?? []) out.push({ ...base, type: "note", date: n.date, text: n.text, noteId: n.id });
    if (p.sell) {
      const r = t.review;
      const text = [p.sell.note, r?.sellWhy, r?.good, r?.improve, r?.next].filter(Boolean).join(" ");
      out.push({ ...base, type: "sell", date: p.sell.date, text, mood: r?.mood ?? null, reviewed: Boolean(r?.at) });
    }
  }
  for (const d of dailies) {
    const skipped = (d.skipped ?? []).map((s) => `${s.name || ""} ${s.code || ""} ${s.reason || ""}`).join(" ");
    out.push({ type: "daily", date: d.id, posId: null, code: (d.skipped ?? []).map((s) => s.code).join(" "), name: (d.skipped ?? []).map((s) => s.name || "").join(" ").trim(), methodId: null, tags: d.tags ?? [], text: `${d.text || ""} ${skipped}`.trim(), mood: d.mood ?? null });
  }
  const order = { daily: 0, sell: 1, note: 2, buy: 3 };
  return out.sort((a, b) => cmp(b.date, a.date) || order[a.type] - order[b.type]);
}

// 一覧の絞り込み。query はキーワード（銘柄名・コード・本文）、code は銘柄、methodId は手法、tag はタグ
export function filterTimeline(entries, { query = "", code = "", methodId = "", tag = "" } = {}) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return entries.filter((e) => {
    if (methodId && e.methodId !== methodId) return false;
    if (tag && !(e.tags ?? []).includes(tag)) return false;
    if (code && !`${e.code} ${e.name}`.toLowerCase().includes(code.toLowerCase())) return false;
    const hay = `${e.code} ${e.name} ${e.text} ${(e.tags ?? []).join(" ")} ${e.mood ?? ""}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

// その月のカレンダー（月曜始まり）。weeks は 7日ずつの配列、日付のない枠は null
export function monthGrid(ym, entries) {
  const [y, m] = ym.split("-").map(Number);
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const lead = (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7;
  const counts = {};
  for (const e of entries) if (e.date.startsWith(ym)) counts[e.date] = (counts[e.date] || 0) + 1;
  const cells = Array(lead).fill(null);
  for (let d = 1; d <= days; d++) {
    const date = `${ym}-${String(d).padStart(2, "0")}`;
    cells.push({ date, day: d, count: counts[date] || 0 });
  }
  while (cells.length % 7) cells.push(null);
  const weeks = [];
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));
  return weeks;
}

export function shiftMonth(ym, step) {
  const [y, m] = ym.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + step, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

// 見送った銘柄の、その後の値動き（書いた日の終値 → 今の終値）。対象外・値段なしなら null
export function skippedMove(skip, latest) {
  if (!(skip.closeAtNote > 0) || !(latest?.close > 0)) return null;
  return { from: skip.closeAtNote, now: latest.close, asOf: latest.date ?? null, changePct: (latest.close / skip.closeAtNote - 1) * 100 };
}

// 日々の日記の入力チェック
export function validateDaily(d) {
  const errors = [];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d.id || "")) errors.push("日付を入れてください。");
  if (d.mood && !MOODS.includes(d.mood)) errors.push("気分の選び方が正しくありません。");
  if (d.ruleKept && !(d.ruleKept in RULE_KEPT)) errors.push("ルールを守れたかの選び方が正しくありません。");
  for (const s of d.skipped ?? []) if (!(s.code || s.name)) errors.push("見送った銘柄のコードか名前を入れてください。");
  return errors;
}

// 振り返りの入力チェック
export function validateReview(r) {
  const errors = [];
  if (!(r.asPlanned in AS_PLANNED)) errors.push("計画どおりに売れたかを選んでください。");
  if (r.mood && !MOODS.includes(r.mood)) errors.push("気分の選び方が正しくありません。");
  return errors;
}

// ------------------------------------------------------------ 保存（IndexedDB）

const now = () => new Date().toISOString();
export const newId = (prefix) => prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

export const getTrade = async (id) => (await db.get("trades", id)) ?? { id, notes: [], tags: [] };
export const allTrades = () => db.getAll("trades");
export const allDailies = () => db.getAll("daily");
export const getDaily = (date) => db.get("daily", date);

export async function saveTrade(rec) {
  return db.put("trades", { notes: [], tags: [], ...rec, updatedAt: now() });
}

export async function addNote(id, date, text) {
  const t = await getTrade(id);
  if (!String(text).trim()) throw new Error("メモを入れてください。");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || "")) throw new Error("日付を入れてください。");
  t.notes = [...(t.notes ?? []), { id: newId("n"), date, text: String(text).trim(), at: now() }].sort((a, b) => cmp(a.date, b.date));
  return saveTrade(t);
}

export async function deleteNote(id, noteId) {
  const t = await getTrade(id);
  t.notes = (t.notes ?? []).filter((n) => n.id !== noteId);
  return saveTrade(t);
}

export async function saveReview(id, review) {
  const errors = validateReview(review);
  if (errors.length) throw new Error(errors.join("\n"));
  const t = await getTrade(id);
  t.review = { ...review, at: now() };
  return saveTrade(t);
}

export async function saveDaily(rec) {
  const errors = validateDaily(rec);
  if (errors.length) throw new Error(errors.join("\n"));
  return db.put("daily", { ...rec, updatedAt: now() });
}

export async function deleteDaily(date) {
  for (const img of await imagesOf(date)) await db.remove("images", img.id);
  await db.remove("daily", date);
}

// 取引を消したときに、その日記と画像も消す
export async function deleteTradeDiary(id) {
  for (const img of await imagesOf(id)) await db.remove("images", img.id);
  await db.remove("trades", id);
}

// 画像。owner は取引の id か、日々の日記の日付
export async function imagesOf(owner) {
  return (await db.getAll("images")).filter((x) => x.owner === owner).sort((a, b) => cmp(a.at, b.at));
}

export async function addImage(owner, { type, data }) {
  if (!(data instanceof ArrayBuffer) || !data.byteLength) throw new Error("画像を読み込めませんでした。");
  return db.put("images", { id: newId("i"), owner, type: type || "image/jpeg", data, at: now() });
}

export const deleteImage = (id) => db.remove("images", id);
