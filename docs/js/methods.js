// 手法の管理（フェーズ9A）。取引ごとに「手法」を選び、手法ごとのルールで判定・集計する。
// 計算の部分は画面に依存しない（tests/js でテストする）。手法はブラウザ内の IndexedDB にだけ保存する。
import * as db from "./db.js";

// アプリの既存ルールと連動する手法。細かい分類（買った理由）はこの下に入る
export const LINKED = {
  choruko: { reasons: ["c1", "c2", "c3", "theme"], kind: "contrarian" },
  minervini: { reasons: ["mo", "theme"], kind: "momentum" },
};

export const EARNINGS = { "": "決めていない", avoid: "決算はまたがない", ok: "決算をまたいでもよい" };

const empty = () => ({ entry: "", take: "", stop: "", holding: "", earnings: "", checklist: [] });

// 初期の手法（あとで編集・削除できる）
export const DEFAULT_METHODS = [
  {
    id: "choruko", name: "ちょる子式の逆張り", linked: "choruko",
    rules: {
      entry: "急落・25日線割れ・ボリンジャーバンド・テーマ／業績のどれかに当てはまったとき（細かい分類で選ぶ）",
      take: "細かい分類ごとのアプリの利確ルール（急落前の水準・25日線・バンドの中央線・自分で決めた期限）",
      stop: "シナリオが崩れたとき（−2σ狙いは −3σ を終値で割ったとき）",
      holding: "",
      earnings: "avoid",
      checklist: ["決算はまたがない", "悪材料が出たらチャートに関係なく売る", "迷ったら入らない。入るなら小ロット", "買う理由と売る理由を同じ種類にする"],
    },
  },
  {
    id: "minervini", name: "ミネルヴィニ式の順張り", linked: "minervini",
    rules: {
      entry: "トレンドテンプレートの8条件に合格し、VCP のピボットを上抜けたとき",
      take: "条件は決めていない（自分で判断）",
      stop: "買値から一定の%（設定ファイルの値）で損切り。50日線を出来高を伴って割ったら警戒",
      holding: "",
      earnings: "avoid",
      checklist: ["損切りの%を守る", "決算はまたがない", "悪材料が出たらチャートに関係なく売る", "買う理由と売る理由を同じ種類にする"],
    },
  },
  { id: "longterm", name: "長期投資・積立", linked: null, rules: empty() },
  { id: "dividend", name: "配当・優待", linked: null, rules: empty() },
  { id: "event", name: "決算・ニュース・イベント狙い", linked: null, rules: empty() },
  { id: "own", name: "自己流（その他）", linked: null, rules: empty() },
  { id: "none", name: "手法なし（その場の判断）", linked: null, rules: empty() },
].map((m, i) => ({ ...m, order: i, deleted: false }));

// ------------------------------------------------------------ 計算（画面に依存しない）

// 決済の判定に使うルールが登録されているか。登録がない手法は、ルール違反の判定をしない
export function hasRules(method) {
  if (!method) return false;
  if (method.linked) return true;
  const r = method.rules || {};
  return Boolean((r.entry || "").trim() || (r.take || "").trim() || (r.stop || "").trim() || (r.holding || "").trim() || r.earnings || (r.checklist || []).some((x) => x.trim()));
}

// ルールの要約（AI への相談文や一覧に使う）。未登録なら「ルール未設定」
export function ruleSummary(method) {
  if (!hasRules(method)) return "ルール未設定";
  const r = method.rules || {};
  const parts = [];
  if (r.entry) parts.push(`エントリー: ${r.entry}`);
  if (r.take) parts.push(`利確: ${r.take}`);
  if (r.stop) parts.push(`損切り: ${r.stop}`);
  if (r.holding) parts.push(`保有期間: ${r.holding}`);
  if (r.earnings) parts.push(EARNINGS[r.earnings]);
  const list = (r.checklist || []).filter((x) => x.trim());
  if (list.length) parts.push(`守りたいルール: ${list.join("／")}`);
  return parts.join("。") || "アプリの既存ルール";
}

// 入力チェック。others は同名チェック用の、ほかの手法の一覧
export function validateMethod(method, others = []) {
  const errors = [];
  const name = (method.name || "").trim();
  if (!name) errors.push("手法の名前を入れてください。");
  else if (name.length > 40) errors.push("手法の名前は40文字までにしてください。");
  if (others.some((m) => m.id !== method.id && !m.deleted && m.name.trim() === name)) errors.push("同じ名前の手法があります。");
  if (!(method.rules && method.rules.earnings in EARNINGS)) errors.push("決算をまたぐかの選び方が正しくありません。");
  return errors;
}

// 既存の「買った理由」から手法を決める（フェーズ9より前の記録の移行用）。
// テーマ・業績は逆張り・順張りのどちらでも選べるので、買ったときのモードで決める
export function methodForReason(reason, kind) {
  if (reason === "mo") return "minervini";
  if (reason === "theme") return kind === "momentum" ? "minervini" : "choruko";
  if (["c1", "c2", "c3"].includes(reason)) return "choruko";
  return "none";
}

// 手法の入っていない記録に手法を入れる。買った理由（reason）は消さずに残す。
// 戻り値: { positions, changed }（changed は書き換えた件数）
export function migratePositions(positions) {
  let changed = 0;
  const out = positions.map((p) => {
    if (p.methodId) return p;
    changed++;
    return { ...p, methodId: methodForReason(p.reason, p.kind), methodFrom: "migrated" };
  });
  return { positions: out, changed };
}

// 今の手法（途中で変えていれば最後に変えた手法）
export function currentMethodId(pos) {
  const log = pos.methodLog || [];
  return log.length ? log[log.length - 1].to : pos.methodId;
}

// 途中で手法を変えた（すり替えた）か。一度でも変えていれば、元に戻しても「変えた」とする
export const switched = (pos) => (pos.methodLog || []).length > 0;

// 手法を変えた記録を足したポジションを返す（元のポジションは変えない）
export function switchMethod(pos, to, date, note = "") {
  const from = currentMethodId(pos);
  if (!to || to === from) throw new Error("今と違う手法を選んでください。");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || "")) throw new Error("日付を入れてください。");
  if (date < pos.buyDate) throw new Error("買った日より前の日付は選べません。");
  return { ...pos, methodLog: [...(pos.methodLog || []), { date, from, to, note: note.trim() }] };
}

// 名前の表引き。削除した手法も名前は残す
export function methodName(methods, id) {
  const m = methods.find((x) => x.id === id);
  if (!m) return "（不明な手法）";
  return m.deleted ? `${m.name}（削除済み）` : m.name;
}

// 選べる手法（削除していないもの、並び順どおり）
export const activeMethods = (methods) => methods.filter((m) => !m.deleted).sort((a, b) => a.order - b.order);

// 決済のときに確かめるルール違反（stats.js の VIOLATIONS のキー）。ルールが未登録の手法は空
//   決算をまたいだ … 手法で「決算はまたがない」と決めたときだけ
export function applicableViolations(method) {
  if (!hasRules(method)) return [];
  const keys = ["switch", "ignoredStop", "noMemo"];
  if (method.rules?.earnings === "avoid") keys.unshift("earnings");
  return keys;
}

// 決済のときのチェックリスト（手法に登録した「守りたいルール」）
export const checklistOf = (method) => (method?.rules?.checklist || []).map((x) => x.trim()).filter(Boolean);

// ------------------------------------------------------------ 保存（IndexedDB）

let cache = null;

// 並び順どおりに読む（データベースは id 順で返すため）
const readSorted = async () => (await db.getAll("methods")).sort((a, b) => (a.order ?? 0) - (b.order ?? 0));

// 手法を読み込む。初めて開いたときだけ初期の手法を入れる（全部消しても、また勝手に入れ直さない）
export async function loadMethods() {
  const seeded = await db.get("meta", "methodsSeeded");
  if (!seeded) {
    const now = new Date().toISOString();
    const existing = await db.getAll("methods");
    const add = DEFAULT_METHODS.filter((d) => !existing.some((m) => m.id === d.id)).map((d) => ({ ...structuredClone(d), createdAt: now, updatedAt: now }));
    if (add.length) await db.putMany("methods", add);
    await db.put("meta", { id: "methodsSeeded", at: now });
  }
  cache = await readSorted();
  return cache;
}

// 読み込み済みの手法（loadMethods の後で使う）。データベースが使えないときは初期の手法で動かす
export const methodsCache = () => cache ?? DEFAULT_METHODS;
export const resetMethodsCache = () => (cache = null);

export async function saveMethod(method, all) {
  const errors = validateMethod(method, all);
  if (errors.length) throw new Error(errors.join("\n"));
  const now = new Date().toISOString();
  const value = {
    ...method,
    name: method.name.trim(),
    rules: { ...method.rules, checklist: (method.rules.checklist || []).map((x) => x.trim()).filter(Boolean) },
    createdAt: method.createdAt || now,
    updatedAt: now,
  };
  await db.put("methods", value);
  cache = await readSorted();
  return value;
}

// 削除。過去の取引の集計で名前を出すため、記録は消さずに「削除済み」にする
export async function deleteMethod(id) {
  const m = await db.get("methods", id);
  if (!m) return;
  await db.put("methods", { ...m, deleted: true, updatedAt: new Date().toISOString() });
  cache = await readSorted();
}

export async function moveMethod(id, step) {
  const list = activeMethods(cache ?? (await db.getAll("methods")));
  const i = list.findIndex((m) => m.id === id);
  const j = i + step;
  if (i < 0 || j < 0 || j >= list.length) return;
  [list[i], list[j]] = [list[j], list[i]];
  await db.putMany("methods", list.map((m, order) => ({ ...m, order })));
  cache = await readSorted();
}

export const newMethodId = () => "m" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
