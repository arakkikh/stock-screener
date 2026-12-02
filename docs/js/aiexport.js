// AIに相談するための書き出し（フェーズ9D）。選んだ期間・手法の日記と成績を、どのAIのチャットに貼っても通じる
// 日本語の相談文（相談文＋データ）にする。API は使わない。文字を作るだけで、どこにも送らない。
// 計算だけで画面に依存しない（tests/js でテストする）。
import { ruleSummary } from "./methods.js";
import { adviceTrades, findPatterns, DIARY_DEFAULTS } from "./advice.js";
import { targetOf, envText } from "./diary.js";

export const LENGTHS = { short: "短い版（要約と主要な数字）", long: "詳しい版（取引ごとの日記も含む）" };
export const FORMATS = { md: "表（Markdown）", csv: "CSV", json: "JSON" };
export const AMOUNTS = { ratio: "金額は割合に変換し、実額は含めない", yen: "実額（円換算）も含める" };

export const DEFAULT_TEMPLATES = [
  {
    id: "default",
    name: "行動と手法の改善（標準）",
    text: [
      "1. 私の行動の改善点を3つ、具体的に教えてください。データのどこからそう考えたかも添えてください。",
      "2. 手法ごとの向き不向き（得意な使い方・苦手な使い方）を教えてください。",
      "3. 守れているルールと、崩れているルールを教えてください。崩れる理由として考えられることも。",
      "4. 次の1か月で意識することを1つに絞ると何ですか。",
    ].join("\n"),
  },
  {
    id: "emotion",
    name: "感情と自信度",
    text: [
      "1. 気分や自信度と成績の関係から、私の行動のクセを教えてください。",
      "2. 成績が悪くなりやすい気分のときに、取引の前にできる対策を3つ教えてください。",
    ].join("\n"),
  },
  {
    id: "rules",
    name: "ルールの見直し",
    text: [
      "1. 手法ごとに登録したルールのうち、記録から見て見直したほうがよいものはどれですか。",
      "2. ルールが未設定の手法について、最低限決めておくとよいルールを提案してください。",
    ].join("\n"),
  },
];

const INSTRUCTION = "個別銘柄の売買推奨ではなく、私の行動と手法の改善について答えてください。データにないことは推測だと分かるように書いてください。";

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const r1 = (v) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 10) / 10);
const pctStr = (v) => (v == null ? "—" : `${r1(v)}%`);
const yenStr = (v) => (v == null ? "—" : `${Math.round(v)}円`);

// ------------------------------------------------------------ 表を各形式で書く

// rows … オブジェクトの配列、cols … [[キー, 見出し], ...]
function mdTable(cols, rows) {
  const cell = (v) => String(v ?? "").replace(/\|/g, "／").replace(/\r?\n/g, " ");
  return [`| ${cols.map(([, h]) => h).join(" | ")} |`, `| ${cols.map(() => "---").join(" | ")} |`, ...rows.map((r) => `| ${cols.map(([k]) => cell(r[k])).join(" | ")} |`)].join("\n");
}

function csvTable(cols, rows) {
  const cell = (v) => {
    const s = String(v ?? "");
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return ["```csv", cols.map(([, h]) => cell(h)).join(","), ...rows.map((r) => cols.map(([k]) => cell(r[k])).join(",")), "```"].join("\n");
}

const table = (format, cols, rows) => (rows.length ? (format === "csv" ? csvTable(cols, rows) : mdTable(cols, rows)) : "（なし）");

// ------------------------------------------------------------ 材料をまとめる

// 期間・手法で絞る。期間中に買った取引と、期間中に決済した取引の両方を対象にする
export function selectRecords({ positions, journals = [], dailies = [], from, to, methodIds = null }) {
  const inRange = (d) => d && d >= from && d <= to;
  const methodOk = (p) => !methodIds || methodIds.includes(p.methodId ?? "none");
  const picked = positions.filter((p) => methodOk(p) && (inRange(p.buyDate) || inRange(p.sell?.date)));
  const ids = new Set(picked.map((p) => p.id));
  return {
    positions: picked,
    closed: picked.filter((p) => inRange(p.sell?.date)),
    journals: journals.filter((j) => ids.has(j.id)),
    dailies: dailies.filter((d) => inRange(d.id)).sort((a, b) => cmp(a.id, b.id)),
  };
}

// 成績の集計（金額は ratio なら損益率と R だけ、yen なら円換算の金額も）
function summaryOf(trades, amounts) {
  const n = trades.length;
  const wins = trades.filter((t) => t.pnl > 0);
  const rs = trades.filter((t) => t.r != null).map((t) => t.r);
  const mean = (l) => (l.length ? l.reduce((a, b) => a + b, 0) / l.length : null);
  const out = {
    件数: n,
    勝率: n ? pctStr((wins.length / n) * 100) : "—",
    平均損益率: pctStr(mean(trades.map((t) => t.ret))),
    平均R: rs.length ? r1(mean(rs)) : "—",
    平均保有日数: n ? r1(mean(trades.map((t) => t.days))) : "—",
  };
  if (amounts === "yen") out.損益合計 = yenStr(trades.reduce((a, t) => a + (t.pnlJpy ?? 0), 0));
  return out;
}

function groupRows(trades, keyOf, labelOf, amounts) {
  const map = new Map();
  for (const t of trades) {
    const k = keyOf(t);
    if (k == null) continue;
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(t);
  }
  return [...map.entries()].map(([k, list]) => ({ 区分: labelOf(k), ...summaryOf(list, amounts) })).sort((a, b) => b.件数 - a.件数);
}

const MOOD_COLS = (amounts) => [["区分", "区分"], ["件数", "件数"], ["勝率", "勝率"], ["平均損益率", "平均損益率"], ["平均R", "平均R"], ["平均保有日数", "平均保有日数"], ...(amounts === "yen" ? [["損益合計", "損益合計（円）"]] : [])];

// 取引1件ずつの行（詳しい版）
function tradeRow(p, j, nameOf, amounts, usdjpy, capitalJpy) {
  const fx = p.market === "us" ? usdjpy : 1;
  const row = {
    買った日: p.buyDate,
    銘柄: `${p.name}${p.code ? `（${p.code}）` : ""}`,
    市場: p.market === "us" ? "米国" : "日本",
    手法: nameOf(p.methodId ?? "none"),
    途中で手法変更: (p.methodLog ?? []).length || p.sell?.methodHeld === "changed" ? "あり" : "なし",
    自信度: j?.confidence ?? "",
    気分: j?.mood ?? "",
    決済日: p.sell?.date ?? "保有中",
    損益率: p.sell ? pctStr((p.sell.price / p.buyPrice - 1) * 100) : "",
    R倍数: "",
    保有日数: p.sell ? Math.round((new Date(p.sell.date) - new Date(p.buyDate)) / 86400000) : "",
    売った理由: p.sell?.reason ?? "",
    ルール違反: p.sell ? (p.sell.noRules ? "ルール未設定" : Object.entries(p.sell.violations ?? {}).some(([, v]) => v) || (p.sell.checks ?? []).some((c) => !c.kept) ? "あり" : "なし") : "",
  };
  const stop0 = p.stop0 > 0 ? p.stop0 : p.stop > 0 ? p.stop : null;
  if (p.sell && stop0 && stop0 < p.buyPrice) row.R倍数 = r1((p.sell.price - p.buyPrice) / (p.buyPrice - stop0));
  if (amounts === "ratio") {
    // 資金に対する割合（資金設定があるときだけ）
    row.資金に対する買い金額 = capitalJpy > 0 && fx > 0 ? pctStr(((p.buyPrice * p.qty * fx) / capitalJpy) * 100) : "";
  } else {
    row.買値 = p.buyPrice;
    row.数量 = p.qty;
    row.売値 = p.sell?.price ?? "";
    row.損益円 = p.sell && fx > 0 ? Math.round(((p.sell.price - p.buyPrice) * p.qty - (p.sell.fee || 0)) * fx) : "";
  }
  return row;
}

// 取引ごとの日記の文（詳しい版）
function tradeNotes(p, j, nameOf) {
  const lines = [`### ${p.buyDate} ${p.name}${p.code ? `（${p.code}）` : ""}／${nameOf(p.methodId ?? "none")}`];
  const add = (label, v) => v && lines.push(`- ${label}: ${String(v).replace(/\r?\n/g, " ")}`);
  add("なぜこの銘柄か", p.memo?.why);
  add("根拠", p.memo?.basis);
  add("何が起きたら負けか", p.memo?.lose);
  add("利確の計画", p.plan?.take);
  add("損切りの計画", p.plan?.stop);
  add("想定の保有期間", p.plan?.holding);
  add("利確目標", targetOf(p) ? "あり" : "");
  add("その日の環境", j?.env ? envText(j.env) : "");
  for (const x of p.methodLog ?? []) add(`${x.date} 手法を変更`, `「${nameOf(x.to)}」へ${x.note ? `（${x.note}）` : ""}`);
  for (const n of j?.notes ?? []) add(`${n.date} 保有中のメモ`, n.text);
  if (p.sell) {
    add("決済", `${p.sell.date}、${p.sell.reason}${p.sell.note ? `（${p.sell.note}）` : ""}`);
    if (p.sell.methodHeld === "changed") add("持ち方", "買ったときと違う考え方で持ち続けた");
    for (const c of p.sell.checks ?? []) add(c.kept ? "守れたルール" : "崩れたルール", c.text);
  }
  const r = j?.review;
  if (r) {
    add("計画どおりに売れたか", { yes: "はい", partial: "一部", no: "いいえ" }[r.asPlanned]);
    add("売った理由", r.sellWhy);
    add("良かった点", r.good);
    add("改善点", r.improve);
    add("次に活かすこと", r.next);
    add("振り返りのときの気分", r.mood);
  }
  return lines.join("\n");
}

// ------------------------------------------------------------ 相談文

//   opts.positions/journals/dailies … 記録（日記は IndexedDB から読んだもの）
//   opts.methods … 手法の一覧、opts.from/to … 期間、opts.methodIds … 手法（null ならすべて）
//   opts.length … short/long、opts.format … md/csv/json、opts.amounts … ratio/yen
//   opts.question … 質問（テンプレート）、opts.usdjpy、opts.capitalJpy（資金。割合の計算だけに使い、文には出さない）
export function buildConsult(opts) {
  const { methods = [], from, to, length = "short", format = "md", amounts = "ratio", question = DEFAULT_TEMPLATES[0].text, usdjpy = null, capitalJpy = null, cfg = DIARY_DEFAULTS.advice } = opts;
  const nameOf = (id) => methods.find((m) => m.id === id)?.name ?? (id === "none" ? "手法なし" : id);
  const sel = selectRecords(opts);
  const jById = new Map(sel.journals.map((j) => [j.id, j]));
  const trades = adviceTrades(sel.closed, sel.journals, usdjpy);
  const usedIds = [...new Set(sel.positions.map((p) => p.methodId ?? "none"))];
  const used = usedIds.map((id) => methods.find((m) => m.id === id) ?? { id, name: nameOf(id), rules: {} });

  // ルールの要約（未登録は「ルール未設定」）
  const rules = used.map((m) => `- ${m.name}: ${ruleSummary(m)}`).join("\n") || "- （この期間の取引はありません）";
  const overall = summaryOf(trades, amounts);
  const cols = MOOD_COLS(amounts);
  const byMethod = groupRows(trades, (t) => t.methodId ?? "none", nameOf, amounts);
  const byMood = groupRows(trades, (t) => t.mood, (k) => k, amounts);
  const byConf = groupRows(trades, (t) => t.confidence, (k) => `自信度${k}`, amounts).sort((a, b) => cmp(a.区分, b.区分));
  const switched = groupRows(trades, (t) => (t.switched ? "変えた" : "変えていない"), (k) => k, amounts);
  // ルール違反（手法ごと）
  const violRows = used
    .map((m) => {
      const list = trades.filter((t) => (t.methodId ?? "none") === m.id);
      if (!list.length) return null;
      if (list.every((t) => t.noRules)) return { 手法: m.name, 決済: list.length, 違反あり: "ルール未設定", 違反の損益率合計: "" };
      const v = list.filter((t) => t.violated && !t.noRules);
      return { 手法: m.name, 決済: list.length, 違反あり: v.length, 違反の損益率合計: pctStr(v.reduce((a, t) => a + t.ret, 0)), ...(amounts === "yen" ? { 違反の損益合計: yenStr(v.reduce((a, t) => a + (t.pnlJpy ?? 0), 0)) } : {}) };
    })
    .filter(Boolean);
  const violCols = [["手法", "手法"], ["決済", "決済の件数"], ["違反あり", "違反のあった件数"], ["違反の損益率合計", "違反した取引の損益率の合計"], ...(amounts === "yen" ? [["違反の損益合計", "違反した取引の損益合計（円）"]] : [])];
  // 崩れたルール（チェックリスト）
  const checkMap = new Map();
  for (const t of trades) for (const c of t.pos.sell.checks ?? []) {
    const r = checkMap.get(c.text) ?? { ルール: c.text, 守れた: 0, 確認した回数: 0 };
    r.確認した回数++;
    if (c.kept) r.守れた++;
    checkMap.set(c.text, r);
  }
  const checks = [...checkMap.values()];
  // 割合のときは、パターンの文も金額（円）の代わりに損益率で書く
  const patterns = findPatterns(trades, { cfg, nameOf, money: amounts === "yen" }).slice(0, cfg.max_patterns ?? 3);
  const patternText = patterns.map((p) => `- ${p.title}${p.few ? "（参考値）" : ""}: ${p.fact}`).join("\n");

  const head = [
    "# トレードの振り返りの相談",
    "",
    "あなたは、個人投資家の行動とトレード手法の改善を手伝うコーチです。以下は私のトレード日記と成績の記録です。",
    INSTRUCTION,
    "",
    `- 期間: ${from} 〜 ${to}`,
    `- 対象の手法: ${opts.methodIds ? used.map((m) => m.name).join("、") || "（なし）" : "すべて"}`,
    `- 金額: ${amounts === "ratio" ? "割合（損益率・R倍数・資金に対する割合）に変換しています。実際の金額は含めていません。" : "円換算の実額を含めています。"}`,
    "- R倍数: 買値と最初に決めた損切り価格の差を1Rとして、何R勝った／負けたか。",
    "",
    "## 質問",
    question.trim(),
    "",
    "## 期間中に使った手法と、私が登録したルール",
    "（ルールを登録していない手法は「ルール未設定」と書いています。その手法ではルール違反の判定をしていません）",
    rules,
  ];

  if (format === "json") {
    const data = {
      期間: { from, to },
      成績の要約: overall,
      手法別: byMethod,
      手法の途中変更: switched,
      気分別: byMood,
      自信度別: byConf,
      ルール違反: violRows,
      チェックリスト: checks,
      アプリが見つけたパターン: patterns.map((p) => ({ パターン: p.title, 参考値: p.few })),
      ...(length === "long"
        ? {
            取引: sel.positions.map((p) => ({ ...tradeRow(p, jById.get(p.id), nameOf, amounts, usdjpy, capitalJpy), 日記: tradeNotes(p, jById.get(p.id), nameOf).split("\n").slice(1).map((x) => x.replace(/^- /, "")) })),
            日々の日記: sel.dailies.map(dailyObj),
          }
        : {}),
    };
    return [...head, "", "## データ（JSON）", "```json", JSON.stringify(data, null, 2), "```", ""].join("\n");
  }

  const body = [
    "",
    "## 成績の要約（期間中に決済した取引）",
    table(format, cols.slice(1), [overall]),
    "",
    "## 手法別の成績",
    table(format, cols, byMethod),
    "",
    "## 手法を途中で変えた取引",
    table(format, cols, switched),
    "",
    "## ルール違反",
    table(format, violCols, violRows),
    checks.length ? `\n守りたいルール（チェックリスト）の守れた回数:\n${table(format, [["ルール", "ルール"], ["守れた", "守れた回数"], ["確認した回数", "確認した回数"]], checks)}` : "",
    "",
    "## 感情・自信度との関係",
    "気分別:",
    table(format, cols, byMood),
    "",
    "自信度別（1〜5）:",
    table(format, cols, byConf),
    "",
    "## アプリが自動で見つけたパターン（参考）",
    patternText || "（件数が少なく、まだありません）",
  ];
  if (length === "long") {
    const rows = sel.positions.map((p) => tradeRow(p, jById.get(p.id), nameOf, amounts, usdjpy, capitalJpy));
    const tcols = Object.keys(rows[0] ?? {}).map((k) => [k, k]);
    body.push(
      "",
      "## 取引の一覧",
      table(format, tcols, rows),
      "",
      "## 取引ごとの日記",
      sel.positions.map((p) => tradeNotes(p, jById.get(p.id), nameOf)).join("\n\n") || "（なし）",
      "",
      "## 日々の日記",
      sel.dailies.map(dailyText).join("\n\n") || "（なし）",
    );
  }
  body.push("", "---", INSTRUCTION, "");
  return [...head, ...body].join("\n");
}

const RULE_KEPT = { yes: "守れた", no: "守れなかった", none: "取引なし" };
function dailyObj(d) {
  return { 日付: d.id, 気分: d.mood ?? "", ルール: RULE_KEPT[d.ruleKept] ?? "", 感想: d.text ?? "", 見送り: (d.skipped ?? []).map((s) => `${s.name || s.code}${s.reason ? `（${s.reason}）` : ""}`) };
}
function dailyText(d) {
  const o = dailyObj(d);
  return [`### ${o.日付}`, o.気分 && `- 気分: ${o.気分}`, o.ルール && `- ルールを守れたか: ${o.ルール}`, o.感想 && `- 相場の感想: ${o.感想.replace(/\r?\n/g, " ")}`, o.見送り.length && `- 見送った銘柄: ${o.見送り.join("、")}`]
    .filter(Boolean)
    .join("\n");
}

// 文字数の目安
export const charCount = (text) => [...text].length;
