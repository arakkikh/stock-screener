// 図鑑の項目の一覧と、検索・読む順番。中身はカテゴリごとのファイルに書いている。
//
// 1項目の形:
//   id, name, aka（別名）, cat（カテゴリ）, level（1 初級 / 2 中級 / 3 上級）
//   summary（ひとことで言うと）, fig（模式図。figure.js を参照）, figNote（図の説明）, figs（追加の図 [{ title, fig, note }]）
//   how（見方と成り立ち）, buy（買いの合図）, sell（売りの合図）, conds（成立の条件）,
//   traps（ダマシと注意点・よくある失敗）, settings（よく使われる設定値）, combo（相性の良い組み合わせ）,
//   links（関連する項目の id）, detect（アプリでの扱い { keys: [データ側のサインの名前], note }）, words（検索用の言葉）
import { PATTERN_ITEMS } from "./items_patterns.js";
import { CANDLE_ITEMS } from "./items_candles.js";
import { MA_VOLUME_ITEMS } from "./items_ma_volume.js";
import { INDICATOR_ITEMS } from "./items_indicators.js";
import { CONCEPT_ITEMS } from "./items_concepts.js";

export const CATEGORIES = [
  ["reversal", "チャートパターン（天井・底の反転）"],
  ["continuation", "チャートパターン（トレンド継続）"],
  ["candle", "ローソク足"],
  ["ma", "移動平均線"],
  ["volume", "出来高"],
  ["indicator", "オシレーター・その他の指標"],
  ["concept", "考え方"],
];

export const LEVELS = { 1: "初級", 2: "中級", 3: "上級" };

export const ITEMS = [...PATTERN_ITEMS, ...CANDLE_ITEMS, ...MA_VOLUME_ITEMS, ...INDICATOR_ITEMS, ...CONCEPT_ITEMS];

const BY_ID = new Map(ITEMS.map((it) => [it.id, it]));
export const itemById = (id) => BY_ID.get(id) ?? null;

// 初めての人向けの読む順番
export const READING_ORDER = [
  "candle-basics",
  "big-candle",
  "trend-dow",
  "support-resistance",
  "trendline",
  "ma-basics",
  "ma-periods",
  "golden-cross",
  "volume-basics",
  "breakout-pullback",
  "double-bottom",
  "inverse-hs",
  "box",
  "fakeout",
  "stop-loss",
  "timeframes",
];

// データ側のサインの名前 → 図鑑の項目（既存の画面からのリンクに使う）
export const SIGNAL_ITEM = {};
for (const it of ITEMS) for (const key of it.detect?.keys ?? []) SIGNAL_ITEM[key] ??= it.id;
// 買い条件・その他の表示からのリンク
Object.assign(SIGNAL_ITEM, {
  cond1: "big-candle",
  cond2: "ma-deviation",
  cond3: "bollinger",
  cond4: "rci",
  bb3: "bollinger",
  perfect_order: "perfect-order",
  template: "trend-template",
  rs: "relative-strength",
  health: "dd-ftd",
});

// ひらがなをカタカナにそろえ、英字は小文字にし、空白・記号を除く（検索で表記ゆれを吸収するため）
export function normalize(text) {
  return String(text ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[ぁ-ゖ]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60))
    .replace(/[\s・（）()「」、。／/ー－-]/g, "");
}

const HAYSTACK = new Map(
  ITEMS.map((it) => [it.id, normalize([it.name, ...(it.aka ?? []), ...(it.words ?? []), it.summary].join(" "))]),
);

// キーワード検索。空白で区切った言葉をすべて含む項目を返す（名前に含むものを先に並べる）
export function searchItems(query) {
  const words = String(query ?? "")
    .split(/[\s　]+/)
    .map(normalize)
    .filter(Boolean);
  if (!words.length) return ITEMS;
  const hits = ITEMS.filter((it) => words.every((w) => HAYSTACK.get(it.id).includes(w)));
  const inName = (it) => words.every((w) => normalize([it.name, ...(it.aka ?? [])].join(" ")).includes(w));
  return [...hits.filter(inName), ...hits.filter((it) => !inName(it))];
}
