// 画面側の計算（出口ルール・損益集計・決算警告・資金管理）のテスト。
// 実行: python -m pytest tests/test_js.py （ブラウザで tests/js/index.html を開いても結果が見られる）
import { exitPlan, findDropReference, validatePosition, reasonLabel, REASONS_BY_KIND } from "../../docs/js/exits.js";
import { pnl, ytd } from "../../docs/js/ledger.js";
import { earningsStatus } from "../../docs/js/earnings.js";
import { store, exportAll, importAll } from "../../docs/js/store.js";
import { tradeOf, summarize, groupStats, kindOf, autoViolations, hasViolation, vsIndex, ytdVsIndex, SWITCH_REASON } from "../../docs/js/stats.js";
import { earningsEvents, bannerHTML, earningLink, filterEarnings } from "../../docs/js/calendar.js";
import { setHealth, setHealthStudy, entrySupplement } from "../../docs/js/healthview.js";
import { upsert, removeDate, avgVolume, marginState, shortRatioState, flowSummary } from "../../docs/js/supply.js";
import { lastFriday } from "../../docs/js/supplyview.js";
import { exportBackup, importBackup } from "../../docs/js/store.js";
import * as db from "../../docs/js/db.js";
import {
  DEFAULT_METHODS, hasRules, ruleSummary, validateMethod, methodForReason, migratePositions, currentMethodId, switched, switchMethod,
  methodName, activeMethods, applicableViolations, checklistOf, loadMethods, saveMethod, deleteMethod, moveMethod, resetMethodsCache, methodsCache,
} from "../../docs/js/methods.js";
import {
  parseTags, envSnapshot, envText, targetOf, pendingReviews, timeline, filterTimeline, monthGrid, shiftMonth, skippedMove, validateDaily, validateReview,
  getTrade, saveTrade, addNote, deleteNote, saveReview, saveDaily, getDaily, deleteDaily, deleteTradeDiary, imagesOf, addImage, allTrades,
} from "../../docs/js/diary.js";
import {
  DIARY_DEFAULTS, diaryConfig, adviceTrades, findPatterns, streakBefore, weekStart, periodRange, shiftPeriod, periodReview, entryCaution, methodRows, evidence,
} from "../../docs/js/advice.js";
import { buildConsult, selectRecords, DEFAULT_TEMPLATES, charCount } from "../../docs/js/aiexport.js";
import { SETTINGS_KEY, capitalJpy, riskPctOf, stopCandidates, positionSize, portfolioRisk } from "../../docs/js/sizing.js";
import { ITEMS, CATEGORIES, LEVELS, READING_ORDER, SIGNAL_ITEM, itemById, searchItems, normalize } from "../../docs/js/zukan/items.js";
import { figureSVG } from "../../docs/js/zukan/figure.js";
import { filterItems, toggleFavorite, setRead, isFavorite, isRead, zukanLink } from "../../docs/js/zukanview.js";
import { REVERSAL, WARNING, OTHER } from "../../docs/js/labels.js";
import { exampleFigure, resultText } from "../../docs/js/zukan/examples.js";
import { currentStocks, statsHTML } from "../../docs/js/zukanlive.js";
import {
  makeRng, sideOf, bareFigure, distractors, maskName, questionName, questionSide, questionTrap, questionSummary, questionChart, questionAfter,
  typesFor, planSession, recordAnswer, summarizeLog, itemStats, weakItems, LOG_MAX,
} from "../../docs/js/zukan/quiz.js";

const results = { passed: 0, failed: [] };
function test(name, fn) {
  try { fn(); results.passed++; } catch (err) { results.failed.push(`${name}: ${err.message}`); }
}
// データベース（IndexedDB）を使うテストは非同期なので、最後にまとめて順に実行する
const asyncTests = [];
const atest = (name, fn) => asyncTests.push([name, fn]);
function eq(actual, expected) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a !== e) throw new Error(`期待 ${e} / 実際 ${a}`);
}

const cfg = {
  buy: { drop_pct: -2.5, bb_period: 20 },
  ma: { short: 5, mid: 25, long: 100 },
  exit: { drop_lookback_days: 10 },
  momentum: { exit: { stop_warn_pct: -7, stop_loss_pct: -8, ma_break_volume_ratio: 1.5 } },
};
const stock = (close, levels = {}) => ({ close, levels: { ma_mid: 110, bb_mid: 108, bb_l2: 96, bb_l3: 92, ...levels } });

// ---- 条件1の利確水準 ----
const chart = {
  t: ["2026-11-02", "2026-11-03", "2026-11-04", "2026-11-05", "2026-11-06"],
  c: [1000, 1005, 940, 950, 955],
};
test("急落日を見つけ、前日終値の−2.5%を利確水準にする", () => {
  eq(findDropReference(chart, "2026-11-05", cfg, 1), { dropDate: "2026-11-04", refClose: 1005, target: 979.9 });
});
test("急落日に買った場合も同じ水準になる", () => {
  eq(findDropReference(chart, "2026-11-04", cfg, 1).target, 979.9);
});
test("買った日より後の急落は使わない", () => {
  eq(findDropReference(chart, "2026-11-03", cfg, 1), null);
});
test("データの最終日より後に買った場合は、最終日からさかのぼる", () => {
  eq(findDropReference(chart, "2026-11-10", cfg, 1).dropDate, "2026-11-04");
});
test("さかのぼる日数を過ぎた急落は使わない", () => {
  eq(findDropReference(chart, "2026-11-06", { ...cfg, exit: { drop_lookback_days: 2 } }, 1), null);
});
test("ちょうど−2.5%は急落とみなす", () => {
  eq(findDropReference({ t: ["a", "b"], c: [100, 97.5] }, "b", cfg, 2).target, 97.5);
});
test("急落がなければ null", () => {
  eq(findDropReference({ t: ["a", "b", "c"], c: [100, 99, 98] }, "c", cfg, 1), null);
});

// ---- 出口ルール ----
test("条件1: 利確水準に届いたら到達、損切りは自分で判断", () => {
  const pos = { reason: "c1", target: 980 };
  eq(exitPlan(pos, stock(985), cfg, "2026-11-10").take.hit, true);
  eq(exitPlan(pos, stock(979), cfg, "2026-11-10").take.hit, false);
  eq(exitPlan(pos, stock(979), cfg, "2026-11-10").take.level, 980);
  eq(exitPlan(pos, stock(979), cfg, "2026-11-10").stop.manual, true);
});
test("条件2: 25日線まで戻したら利確", () => {
  const plan = exitPlan({ reason: "c2" }, stock(110), cfg, "2026-11-10");
  eq([plan.take.level, plan.take.hit], [110, true]);
  eq(exitPlan({ reason: "c2" }, stock(109.9), cfg, "2026-11-10").take.hit, false);
});
test("条件3: 中央線まで戻したら利確", () => {
  const plan = exitPlan({ reason: "c3", aim: "3" }, stock(108), cfg, "2026-11-10");
  eq([plan.take.level, plan.take.hit], [108, true]);
});
test("条件3（−2σ狙い）: −3σを終値で下抜けたら損切り", () => {
  eq(exitPlan({ reason: "c3", aim: "2" }, stock(91.9), cfg, "2026-11-10").stop.hit, true);
  eq(exitPlan({ reason: "c3", aim: "2" }, stock(92), cfg, "2026-11-10").stop.hit, false);
  eq(exitPlan({ reason: "c3", aim: "2" }, stock(92), cfg, "2026-11-10").stop.level, 92);
});
test("条件3（−3σ狙い）: 損切りは自分で判断", () => {
  const plan = exitPlan({ reason: "c3", aim: "3" }, stock(80), cfg, "2026-11-10");
  eq([plan.stop.manual, plan.stop.hit], [true, null]);
});
test("テーマ・業績: 期限が来たら手仕舞い", () => {
  const pos = { reason: "theme", deadline: "2026-12-31" };
  eq(exitPlan(pos, stock(100), cfg, "2026-12-30").take.hit, false);
  eq(exitPlan(pos, stock(100), cfg, "2026-12-31").take.hit, true);
  eq(exitPlan(pos, stock(100), cfg, "2026-12-31").stop.manual, true);
});
test("銘柄データがなくても落ちない", () => {
  eq(exitPlan({ reason: "c2" }, undefined, cfg, "2026-11-10").take.hit, null);
  eq(exitPlan({ reason: "c3", aim: "2" }, undefined, cfg, "2026-11-10").stop.hit, null);
});
test("買った理由の表示名", () => {
  eq(reasonLabel("c1", cfg), "条件1（前日比 -2.5%以下の急落）");
  eq(reasonLabel("c3", cfg, "2"), "条件3（ボリンジャーバンド −2σ狙い）");
});

const valid = {
  buyDate: "2026-11-05", buyPrice: 950, qty: 100, reason: "c2",
  memo: { why: "大型で流動性がある", basis: "25日線から−6%", lose: "悪材料が出たら" },
};

// ---- 順張りの出口 ----
test("順張り: 買値から−8%で損切り、−7%で警告", () => {
  const pos = { reason: "mo", buyPrice: 1000 };
  const at = (close) => exitPlan(pos, { close }, cfg, "2026-11-10").stop;
  eq([at(940).warn, at(940).hit], [false, false]);
  eq([at(930).warn, at(930).hit], [true, false]);   // ちょうど −7%
  eq([at(925).warn, at(925).hit], [true, false]);
  eq([at(920).warn, at(920).hit], [true, true]);    // ちょうど −8%
  eq([at(900).warn, at(900).hit], [true, true]);
  eq([at(920).level, at(920).warnLevel, at(920).manual], [920, 930, false]);
});
test("順張り: 損切りの%は設定から読む", () => {
  const other = { ...cfg, momentum: { exit: { stop_warn_pct: -4, stop_loss_pct: -5 } } };
  const stop = exitPlan({ reason: "mo", buyPrice: 200 }, { close: 191 }, other, "2026-11-10").stop;
  eq([stop.level, stop.warn, stop.hit], [190, true, false]);
});
test("順張り: 利確は自分で判断。銘柄データがなくても落ちない", () => {
  eq(exitPlan({ reason: "mo", buyPrice: 100 }, { close: 150 }, cfg, "2026-11-10").take.manual, true);
  eq(exitPlan({ reason: "mo", buyPrice: 100 }, undefined, cfg, "2026-11-10").stop.hit, null);
});
test("逆張りと順張りで、選べる買った理由を分ける", () => {
  eq(REASONS_BY_KIND.contrarian.includes("mo"), false);
  eq(REASONS_BY_KIND.momentum.includes("mo"), true);
  eq(REASONS_BY_KIND.momentum.some((k) => ["c1", "c2", "c3"].includes(k)), false);
  eq(reasonLabel("mo", cfg), "順張り（ブレイクアウト）");
  eq(validatePosition({ ...valid, reason: "mo" }), []);
});

// ---- 入力チェック ----
test("正しい入力はエラーなし", () => eq(validatePosition(valid), []));
test("理由メモは3つとも必須", () => {
  eq(validatePosition({ ...valid, memo: { why: "a", basis: " ", lose: "" } }).length, 2);
  eq(validatePosition({ ...valid, memo: undefined }).length, 3);
});
test("数値の誤りを見つける", () => {
  eq(validatePosition({ ...valid, buyPrice: 0, qty: NaN }).length, 2);
});
test("理由ごとの必須項目", () => {
  eq(validatePosition({ ...valid, reason: "c1" }).length, 1);
  eq(validatePosition({ ...valid, reason: "c1", target: 980 }), []);
  eq(validatePosition({ ...valid, reason: "c3" }).length, 1);
  eq(validatePosition({ ...valid, reason: "c3", aim: "2" }), []);
  eq(validatePosition({ ...valid, reason: "theme" }).length, 1);
  eq(validatePosition({ ...valid, reason: "theme", deadline: "2027-03-31" }), []);
  eq(validatePosition({ ...valid, reason: "c4" }).length, 1);
});

// ---- 損益の集計 ----
const trade = (market, date, buy, sell, qty = 100, fee = 0) => ({ market, buyPrice: buy, qty, sell: { date, price: sell, fee } });
test("損益 = (売値 − 買値) × 株数 − 手数料", () => {
  eq(pnl(trade("jp", "2026-03-01", 1000, 1100, 100, 500)), 9500);
  eq(pnl(trade("jp", "2026-03-01", 1000, 900, 100)), -10000);
});
test("市場ごとに集計し、合計は円換算する", () => {
  const r = ytd([trade("jp", "2026-02-01", 1000, 1100), trade("us", "2026-03-01", 100, 110, 10)], 2026, 150, 30);
  eq([r.jp, r.us, r.totalJpy, r.count, r.status], [10000, 100, 25000, 2, "ok"]);
});
test("去年の決済と保有中のポジションは含めない", () => {
  const open = { market: "jp", buyPrice: 1000, qty: 100 };
  const r = ytd([trade("jp", "2025-12-30", 1000, 2000), open, trade("jp", "2026-01-05", 1000, 1010)], 2026, 150, 30);
  eq([r.jp, r.count], [1000, 1]);
});
test("決済がなければ none", () => eq(ytd([], 2026, 150, 30).status, "none"));
test("利益が最高額の30%以下に減ったら警告", () => {
  const up = trade("jp", "2026-02-01", 1000, 1100);          // +10,000
  eq(ytd([up, trade("jp", "2026-03-01", 1000, 931)], 2026, 150, 30).status, "ok");    // 残り 3,100
  eq(ytd([up, trade("jp", "2026-03-01", 1000, 930)], 2026, 150, 30).status, "warn");  // 残り 3,000
});
test("利益がゼロ以下になったら撤退", () => {
  const up = trade("jp", "2026-02-01", 1000, 1100);
  eq(ytd([up, trade("jp", "2026-03-01", 1000, 900)], 2026, 150, 30).status, "retreat");
  eq(ytd([trade("jp", "2026-03-01", 1000, 990)], 2026, 150, 30).status, "retreat");
});
test("最高額は決済日の順にたどって求める", () => {
  const r = ytd([trade("jp", "2026-03-01", 1000, 950), trade("jp", "2026-02-01", 1000, 1100)], 2026, 150, 30);
  eq([r.peakJpy, r.totalJpy], [10000, 5000]);
});
test("ドル建ての損益があるのに為替がなければ判定しない", () => {
  const r = ytd([trade("us", "2026-03-01", 100, 110, 10)], 2026, null, 30);
  eq([r.us, r.totalJpy, r.status], [100, null, "unknown"]);
  eq(ytd([trade("jp", "2026-03-01", 1000, 1100)], 2026, null, 30).status, "ok");
});

// ---- 決算の警告 ----
const earn = { next: "2026-11-13", prev_session: "2026-11-12", last: "2026-08-07" };
test("決算の前営業日と当日だけ警告する", () => {
  eq(earningsStatus(earn, "2026-11-11").soon, false);
  eq(earningsStatus(earn, "2026-11-12").soon, true);
  eq(earningsStatus(earn, "2026-11-13").soon, true);
  eq(earningsStatus(earn, "2026-11-14").soon, false);
});
test("次回が未定なら警告しない", () => {
  eq(earningsStatus({ next: null, last: "2026-10-29" }, "2026-11-11").soon, false);
  eq(earningsStatus(undefined, "2026-11-11").soon, false);
});
test("手入力の決算日が優先される", () => {
  eq(earningsStatus(earn, "2026-11-12", "2026-11-20").soon, false);
  eq(earningsStatus(earn, "2026-11-16", "2026-11-20").soon, true);   // 月曜が決算なら金曜から警告
  eq(earningsStatus(earn, "2026-11-21", "2026-11-20").soon, false);  // 過ぎたら警告しない
});

// ---- エクスポート／インポート ----
test("エクスポートしたデータをインポートすると元に戻る", () => {
  store.set("positions", [{ id: "a", code: "7203" }]);
  store.set("thermo:jp", { fg: 15 });
  const saved = JSON.parse(JSON.stringify(exportAll()));
  store.set("positions", []);
  store.set("extra", 1);
  importAll(saved);
  eq(store.get("positions"), [{ id: "a", code: "7203" }]);
  eq(store.get("thermo:jp"), { fg: 15 });
  eq(store.get("extra"), null);
});
test("関係のないファイルはインポートを断り、今のデータを消さない", () => {
  store.set("positions", [{ id: "keep" }]);
  for (const bad of [null, {}, { app: "other", data: {} }, { app: "stock-screener", data: { positions: "x" } }]) {
    let threw = false;
    try { importAll(bad); } catch { threw = true; }
    eq(threw, true);
  }
  eq(store.get("positions"), [{ id: "keep" }]);
});

// ---- フェーズ5A: 株数の計算 ----
const scfg = {
  ...cfg,
  momentum: { ...cfg.momentum, ma: { fast: 50 } },
  sizing: { risk_pct: 1, stop_pct: -7, lot: 100, max_stock_pct: 25, max_sector_pct: 40 },
};
test("資金の合計は円換算。ドルがあるのに為替がなければ null", () => {
  eq(capitalJpy({ jpy: 1000000, usd: 10000 }, 150), 2500000);
  eq(capitalJpy({ jpy: 1000000 }, null), 1000000);
  eq(capitalJpy({ jpy: 1000000, usd: 1 }, null), null);
  eq(capitalJpy(null, 150), 0);
});
test("許容損失は自分の設定、なければ設定ファイルの初期値", () => {
  eq(riskPctOf({ riskPct: 2 }, scfg), 2);
  eq(riskPctOf({}, scfg), 1);
  eq(riskPctOf({ riskPct: 0 }, scfg), 1);
});
test("日本株: 100株単位に切り捨てる", () => {
  // 資金300万円・1% → 3万円。1株あたり 100円 の損失 → 300株
  const r = positionSize({ buyPrice: 1000, stopPrice: 900, capitalJpy: 3000000, riskPct: 1, lot: 100 });
  eq([r.qty, r.cost, r.loss, r.lossPct, r.tooLarge], [300, 300000, 30000, 1, false]);
  // 1株あたり 70円 → 428株 → 400株
  eq(positionSize({ buyPrice: 1000, stopPrice: 930, capitalJpy: 3000000, riskPct: 1, lot: 100 }).qty, 400);
});
test("割り切れる株数が計算誤差で1単位減らない", () => {
  eq(positionSize({ buyPrice: 0.3, stopPrice: 0.2, capitalJpy: 1000, riskPct: 3, lot: 1 }).qty, 300);
});
test("100株でも許容損失を超えるなら「大きすぎる」", () => {
  // 3万円まで。1株あたり 400円 × 100株 = 4万円
  const r = positionSize({ buyPrice: 5000, stopPrice: 4600, capitalJpy: 3000000, riskPct: 1, lot: 100 });
  eq([r.qty, r.tooLarge, r.basisQty, r.lossJpy], [0, true, 100, 40000]);
});
test("ちょうど許容損失と同じなら買える", () => {
  const r = positionSize({ buyPrice: 5000, stopPrice: 4700, capitalJpy: 3000000, riskPct: 1, lot: 100 });
  eq([r.qty, r.tooLarge, r.lossJpy], [100, false, 30000]);
});
test("必要資金が運用資金を超えないように減らす", () => {
  // 損失の面では 3000株 まで買えるが、資金100万円では 1000株 まで
  const r = positionSize({ buyPrice: 1000, stopPrice: 999, capitalJpy: 1000000, riskPct: 3, lot: 100 });
  eq([r.qty, r.cashLimited, r.unaffordable], [1000, true, false]);
  const poor = positionSize({ buyPrice: 50000, stopPrice: 49999, capitalJpy: 1000000, riskPct: 1, lot: 100 });
  eq([poor.qty, poor.unaffordable, poor.tooLarge], [0, true, false]);
});
test("米国株: 1株単位で、円換算も出す", () => {
  // 資金300万円・1% → 3万円 = 200ドル。1株あたり 8ドル → 25株
  const r = positionSize({ buyPrice: 100, stopPrice: 92, capitalJpy: 3000000, riskPct: 1, fx: 150, lot: 1 });
  eq([r.qty, r.cost, r.costJpy, r.loss, r.lossJpy, r.lossPct], [25, 2500, 375000, 200, 30000, 1]);
});
test("入力の誤りは計算せずに理由を返す", () => {
  const base = { buyPrice: 1000, stopPrice: 900, capitalJpy: 3000000, riskPct: 1, lot: 100 };
  eq(Boolean(positionSize({ ...base, stopPrice: 1000 }).error), true);
  eq(Boolean(positionSize({ ...base, stopPrice: NaN }).error), true);
  eq(Boolean(positionSize({ ...base, capitalJpy: 0 }).error), true);
  eq(Boolean(positionSize({ ...base, fx: null }).error), true);
  eq(positionSize(base).error, undefined);
});

// ---- 損切り価格の候補 ----
test("逆張り: −3σと買値の−7%を候補にする", () => {
  const c = stopCandidates({ kind: "contrarian", reason: "c2", buyPrice: 1000, levels: { bb_l3: 912.34 }, cfg: scfg, digits: 1 });
  eq(c.map((x) => [x.key, x.price]), [["bb3", 912.3], ["pct", 930]]);
});
test("−2σ狙いは、−3σ（損切りルール）を先頭にする", () => {
  const c = stopCandidates({ kind: "contrarian", reason: "c3", aim: "2", buyPrice: 1000, levels: { bb_l3: 950 }, cfg: scfg, digits: 1 });
  eq(c[0].key, "bb3");
  eq(c[0].label.includes("損切りルール"), true);
});
test("買値より高い候補は出さない", () => {
  const c = stopCandidates({ kind: "contrarian", reason: "c2", buyPrice: 1000, levels: { bb_l3: 1010 }, cfg: scfg, digits: 1 });
  eq(c.map((x) => x.key), ["pct"]);
});
test("順張り: 損切りルール（−8%）と50日線", () => {
  const c = stopCandidates({ kind: "momentum", buyPrice: 200, levels: { ma_fast: 190.123 }, cfg: scfg, digits: 2 });
  eq(c.map((x) => [x.key, x.price]), [["mo", 184], ["ma_fast", 190.12]]);
});
test("買値がなければ候補なし", () => {
  eq(stopCandidates({ kind: "contrarian", buyPrice: NaN, cfg: scfg }), []);
});
test("損切り価格は、入力があるときだけ確かめる", () => {
  eq(validatePosition(valid), []);
  eq(validatePosition({ ...valid, stop: 900 }), []);
  eq(validatePosition({ ...valid, stop: NaN }).length, 1);
  eq(validatePosition({ ...valid, stop: 950 }).length, 1);
});

// ---- 全体リスク ----
const holding = (code, market, buyPrice, qty, extra = {}) => ({ code, name: code, market, buyPrice, qty, ...extra });
const infoOf = (table) => (pos) => table[pos.code] ?? {};
test("全部が損切りになった場合の合計損失（円換算）", () => {
  const open = [holding("A", "jp", 1000, 100, { stop: 900 }), holding("B", "us", 100, 10, { stop: 90 })];
  const r = portfolioRisk(open, { capitalJpy: 1000000, usdjpy: 150, cfg: scfg, info: infoOf({}) });
  eq([r.totalLossJpy, r.lossPct, r.totalValueJpy], [25000, 2.5, 250000]);
});
test("損切り価格が未設定のものは合計に含めず、件数を知らせる", () => {
  const open = [holding("A", "jp", 1000, 100, { stop: 900 }), holding("B", "jp", 1000, 100)];
  const r = portfolioRisk(open, { capitalJpy: 1000000, usdjpy: 150, cfg: scfg, info: infoOf({}) });
  eq([r.totalLossJpy, r.noStop.length], [10000, 1]);
});
test("配分は現在値で計算し、セクター・テーマ・市場ごとにまとめる", () => {
  const open = [holding("A", "jp", 1000, 100), holding("B", "jp", 1000, 100), holding("C", "us", 10, 100)];
  const info = infoOf({
    A: { price: 1500, sector: "電気機器", themes: ["半導体"] },
    B: { price: 500, sector: "電気機器", themes: [] },
    C: { price: 10, sector: "Energy", themes: ["半導体", "AI"] },
  });
  const r = portfolioRisk(open, { capitalJpy: 1000000, usdjpy: 150, cfg: scfg, info });
  eq(r.bySector.map((g) => [g.name, g.valueJpy, g.pct]), [["電気機器", 200000, 20], ["Energy", 150000, 15]]);
  eq(r.byTheme.map((g) => [g.name, g.valueJpy]), [["半導体", 300000], ["AI", 150000], ["テーマなし", 50000]]);
  eq(r.byMarket.map((g) => g.name), ["日本株（円）", "米国株（ドル）"]);
});
test("1銘柄・1セクターへの集中を警告する（基準を超えたとき）", () => {
  const info = infoOf({ A: { sector: "銀行業" }, B: { sector: "銀行業" } });
  const at = (qtyA, qtyB) =>
    portfolioRisk([holding("A", "jp", 1000, qtyA), holding("B", "jp", 1000, qtyB)], { capitalJpy: 1000000, usdjpy: 150, cfg: scfg, info }).warnings.map((w) => w.type);
  eq(at(250, 150), []);                  // 25% ちょうど・セクター40% ちょうど
  eq(at(260, 100), ["stock"]);           // 26%
  eq(at(200, 210), ["sector"]);          // セクター 41%
});
test("資金が未設定なら、保有額の合計に対する割合", () => {
  const r = portfolioRisk([holding("A", "jp", 1000, 100), holding("B", "jp", 1000, 300)], { capitalJpy: 0, usdjpy: 150, cfg: scfg, info: infoOf({}) });
  eq([r.base, r.byStock[0].pct, r.lossPct], ["holdings", 75, null]);
});
test("信用建玉の合計が現金（資金 − 現物の買付額）を超えたら警告", () => {
  const info = infoOf({});
  const run = (marginQty) =>
    portfolioRisk([holding("A", "jp", 1000, 600), holding("B", "jp", 1000, marginQty, { margin: true })], { capitalJpy: 1000000, usdjpy: 150, cfg: scfg, info }).margin;
  eq(run(400), { count: 1, marginJpy: 400000, cashJpy: 400000, over: false });
  eq(run(500).over, true);
});
test("為替がなければ米国株を集計から外す", () => {
  const r = portfolioRisk([holding("A", "us", 100, 10, { stop: 90 })], { capitalJpy: 1000000, usdjpy: null, cfg: scfg, info: infoOf({}) });
  eq([r.count, r.noFx.length, r.totalLossJpy], [0, 1, 0]);
});
test("資金設定もエクスポート／インポートの対象になる", () => {
  store.set(SETTINGS_KEY, { jpy: 3000000, usd: 10000, riskPct: 1 });
  const saved = JSON.parse(JSON.stringify(exportAll()));
  store.remove(SETTINGS_KEY);
  importAll(saved);
  eq(store.get(SETTINGS_KEY), { jpy: 3000000, usd: 10000, riskPct: 1 });
  store.remove(SETTINGS_KEY);
});

// ---- フェーズ5B: 売買成績 ----
const closedPos = (buyDate, buyPrice, sellDate, sellPrice, extra = {}) => ({
  market: "jp", code: "X", name: "X", reason: "c2", qty: 100, buyDate, buyPrice, memo: { why: "a", basis: "b", lose: "c" },
  ...extra, sell: { date: sellDate, price: sellPrice, fee: 0, reason: "利確（ルールどおり）", ...(extra.sell || {}) },
});
test("1回分: 損益・保有日数・R倍数", () => {
  const t = tradeOf(closedPos("2026-03-01", 1000, "2026-03-11", 1150, { stop0: 950, stop: 980, sell: { fee: 500 } }), 150);
  eq([t.pnl, t.pnlJpy, t.days, t.r], [14500, 14500, 10, 3]); // R は登録時の損切り幅 50円 で計算
  eq(tradeOf(closedPos("2026-03-01", 1000, "2026-03-02", 900), 150).r, null);
  eq(tradeOf(closedPos("2026-03-01", 1000, "2026-03-02", 900, { stop: 950 }), 150).r, -2); // 古い記録は今の損切り価格
});
test("米国株は円換算。為替がなければ金額の集計から外す", () => {
  const p = closedPos("2026-03-01", 100, "2026-03-02", 110, { market: "us", qty: 10 });
  eq(tradeOf(p, 150).pnlJpy, 15000);
  eq(tradeOf(p, null).pnlJpy, null);
  eq(summarize([tradeOf(p, null)], 10).unconverted, 1);
});
test("勝率・平均利益・平均損失・損益比・期待値", () => {
  const trades = [
    closedPos("2026-01-05", 1000, "2026-01-10", 1100), // +10,000
    closedPos("2026-01-05", 1000, "2026-01-12", 1300), // +30,000
    closedPos("2026-01-05", 1000, "2026-01-14", 900),  // −10,000
    closedPos("2026-01-05", 1000, "2026-01-16", 1000), // 0（勝ちにも負けにも数えない）
  ].map((p) => tradeOf(p, 150));
  const s = summarize(trades, 10);
  eq([s.n, s.win, s.avgWin, s.avgLoss, s.payoff, s.expect, s.totalJpy, s.few], [4, 50, 20000, -10000, 2, 7500, 30000, true]);
});
test("最大連敗は決済日の順に数え、引き分けで途切れる", () => {
  const seq = [["01-10", 900], ["01-05", 900], ["01-20", 900], ["01-15", 1100], ["01-25", 900], ["01-26", 900], ["01-27", 1000]];
  const trades = seq.map(([d, price]) => tradeOf(closedPos("2026-01-01", 1000, `2026-${d}`, price), 150));
  eq(summarize(trades, 10).streak, 3); // 1/5・1/10 で2連敗 → 1/15 勝ち → 1/20・1/25・1/26 で3連敗
  const more = [...trades, tradeOf(closedPos("2026-01-01", 1000, "2026-01-28", 900), 150)];
  eq(summarize(more, 10).streak, 3); // 1/27 の引き分けで途切れるので、1/28 の負けは1連敗目
});
test("件数が基準以上なら参考値の印は付けない", () => {
  const trades = Array.from({ length: 10 }, () => tradeOf(closedPos("2026-01-01", 1000, "2026-01-02", 1010), 150));
  eq(summarize(trades, 10).few, false);
  eq(summarize(trades.slice(1), 10).few, true);
});
test("切り口ごとに分けて集計する", () => {
  const trades = [
    closedPos("2026-01-01", 1000, "2026-01-02", 1100, { reason: "c1" }),
    closedPos("2026-01-01", 1000, "2026-02-02", 900, { reason: "mo", kind: "momentum" }),
    closedPos("2026-01-01", 1000, "2026-02-03", 950, { reason: "c1" }),
  ].map((p) => tradeOf(p, 150));
  eq(groupStats(trades, (t) => t.pos.reason, 10).map((g) => [g.key, g.stats.n]), [["c1", 2], ["mo", 1]]);
  eq(groupStats(trades, (t) => kindOf(t.pos), 10, ["contrarian", "momentum"]).map((g) => g.key), ["contrarian", "momentum"]);
  eq(groupStats(trades, (t) => t.pos.sell.date.slice(0, 7), 10).map((g) => [g.key, g.stats.n]), [["2026-02", 2], ["2026-01", 1]]);
});

// ---- ルール違反の自動判定 ----
const daily = { t: ["2026-03-02", "2026-03-03", "2026-03-04", "2026-03-05", "2026-03-06"], c: [1000, 960, 940, 930, 950] };
test("決算発表日が保有期間にあれば「決算をまたいだ」。発表日に売ればまたいでいない", () => {
  const pos = closedPos("2026-03-02", 1000, "2026-03-06", 950);
  eq(autoViolations(pos, pos.sell, { earningsDates: ["2026-03-04"] }).earnings, true);
  eq(autoViolations(pos, pos.sell, { earningsDates: ["2026-03-06"] }).earnings, false);
  eq(autoViolations(pos, pos.sell, { earningsDates: ["2026-03-02"] }).earnings, true);  // 買った日の引け後に発表
  eq(autoViolations(pos, pos.sell, { earningsDates: ["2026-02-10", "2026-05-10"] }).earnings, false);
  eq(autoViolations(pos, pos.sell, {}).earnings, null); // 決算日が分からなければ自己申告
});
test("損切りラインを下回った翌営業日までに売れば違反ではない", () => {
  const pos = closedPos("2026-03-02", 1000, "2026-03-04", 940, { stop: 970 });
  eq(autoViolations(pos, pos.sell, { chart: daily }).ignoredStop, false);  // 3/3 に割り、3/4 に売った
  const late = closedPos("2026-03-02", 1000, "2026-03-06", 950, { stop: 970 });
  eq(autoViolations(late, late.sell, { chart: daily }).ignoredStop, true);  // 3/3 に割ったのに 3/6 まで持った
  const safe = closedPos("2026-03-02", 1000, "2026-03-06", 950, { stop: 900 });
  eq(autoViolations(safe, safe.sell, { chart: daily }).ignoredStop, false);
});
test("損切り価格や日足がなければ、損切りの違反は自己申告", () => {
  const pos = closedPos("2026-03-02", 1000, "2026-03-06", 950);
  eq(autoViolations(pos, pos.sell, { chart: daily }).ignoredStop, null);
  const withStop = closedPos("2026-03-02", 1000, "2026-03-06", 950, { stop: 950 });
  eq(autoViolations(withStop, withStop.sell, {}).ignoredStop, null);
  const old = closedPos("2026-01-05", 1000, "2026-03-06", 950, { stop: 950 }); // 日足より前に買った
  eq(autoViolations(old, old.sell, { chart: daily }).ignoredStop, null);
});
test("理由メモなし・理由のすり替えの判定", () => {
  const pos = closedPos("2026-03-02", 1000, "2026-03-06", 950, { memo: { why: "a", basis: "", lose: "c" } });
  eq(autoViolations(pos, pos.sell).noMemo, true);
  eq(autoViolations(closedPos("2026-03-02", 1000, "2026-03-06", 950), pos.sell).noMemo, false);
  eq(autoViolations(pos, { ...pos.sell, reason: SWITCH_REASON }).switch, true);
  eq(autoViolations(pos, pos.sell).switch, null);
});
test("違反ありかどうか", () => {
  eq(hasViolation({ violations: { earnings: false, switch: true } }), true);
  eq(hasViolation({ violations: { earnings: false } }), false);
  eq(hasViolation({}), false);
});

// ---- 指数との比較 ----
const nikkei = { t: ["2026-03-02", "2026-03-03", "2026-03-04", "2026-03-06"], c: [40000, 40400, 41000, 42000] };
test("同じ日に同じ金額で指数を売買した場合の損益", () => {
  const v = vsIndex(closedPos("2026-03-02", 1000, "2026-03-06", 1100, { sell: { fee: 300 } }), nikkei);
  eq([v.actual, v.index, v.indexRet], [10000, 5000, 5]); // 実際の損益も手数料を含めない
});
test("休場日は直前の営業日の終値を使い、データより前の取引は比べない", () => {
  eq(vsIndex(closedPos("2026-03-02", 1000, "2026-03-05", 1100), nikkei).index, 2500); // 3/5 は 3/4 の終値
  eq(vsIndex(closedPos("2026-02-01", 1000, "2026-03-05", 1100), nikkei), null);
  eq(vsIndex(closedPos("2026-03-02", 1000, "2026-03-05", 1100), null), null);
});
test("年初来の累計で指数に勝っているか", () => {
  const sp = { t: ["2026-03-02", "2026-03-06"], c: [5000, 5500] };
  const list = [
    closedPos("2026-03-02", 1000, "2026-03-06", 1100),                                   // 実際 +10,000 ／ 指数 +5,000
    closedPos("2026-03-02", 100, "2026-03-06", 105, { market: "us", qty: 10 }),          // +$50 ／ +$100（×150円）
    closedPos("2025-03-02", 1000, "2025-03-06", 2000),                                   // 去年は数えない
    closedPos("2026-01-05", 1000, "2026-03-06", 1100),                                   // 指数のデータより前
    { ...closedPos("2026-03-02", 1000, "2026-03-06", 1100), sell: undefined },          // 保有中
  ];
  const y = ytdVsIndex(list, 2026, { jp: nikkei, us: sp }, 150);
  eq([y.actual, y.index, y.diff, y.count, y.missing, y.beat], [17500, 20000, -2500, 2, 1, false]);
});

// ---- フェーズ6C: イベントカレンダー ----
const calMarkets = {
  jp: { stocks: [
    { code: "7203", name: "トヨタ", earnings: { next: "2026-12-05", prev_session: "2026-12-04" } },
    { code: "6758", name: "ソニー", earnings: { next: "2027-02-01", prev_session: "2027-01-29" } },
  ] },
  us: { stocks: [{ code: "AAPL", name: "Apple", earnings: { next: "2026-12-02", prev_session: "2026-12-01" } }] },
};
const calMomentum = { jp: { stocks: [{ code: "7203", name: "トヨタ", earnings: { next: "2026-12-05" } }, { code: "8035", name: "東エレク", earnings: { next: "2026-12-10" } }] } };
const openPos = [{ market: "jp", code: "7203", name: "トヨタ" }, { market: "jp", code: "9999", name: "外れた銘柄" }];
test("決算予定は期間内だけ、重複なしで集め、保有中に印を付ける", () => {
  const found = earningsEvents(calMarkets, calMomentum, openPos, "2026-12-01", "2026-12-31");
  eq(found.map((e) => [e.code, e.date, e.held]).sort(), [["7203", "2026-12-05", true], ["8035", "2026-12-10", false], ["AAPL", "2026-12-02", false]]);
});
test("手入力の決算日を優先し、対象から外れた保有銘柄も出す", () => {
  store.set("earn:jp:7203", "2026-12-20");
  store.set("earn:jp:9999", "2026-12-15");
  const found = earningsEvents(calMarkets, calMomentum, openPos, "2026-12-01", "2026-12-31");
  eq(found.find((e) => e.code === "7203").date, "2026-12-20");
  eq(found.find((e) => e.code === "9999").held, true);
  store.remove("earn:jp:7203"); store.remove("earn:jp:9999");
});
const calEvents = { events: [
  { date: "2026-12-09", prev: "2026-12-08", name: "FOMC", market: "us", important: true },
  { date: "2026-12-18", prev: "2026-12-17", name: "オプション満期日", market: "us", important: false },
] };
test("重要イベントの前営業日と当日だけ注意を出す", () => {
  eq(bannerHTML(calEvents, calMarkets, [], "2026-12-07"), "");
  eq(bannerHTML(calEvents, calMarkets, [], "2026-12-08").includes("次の営業日（12/9）はFOMC"), true);
  eq(bannerHTML(calEvents, calMarkets, [], "2026-12-09").includes("今日はFOMC"), true);
  eq(bannerHTML(calEvents, calMarkets, [], "2026-12-17"), ""); // 重要でないイベント
});
test("保有銘柄の決算が近いと注意を出す（決算前営業日と当日）", () => {
  eq(bannerHTML(calEvents, calMarkets, openPos, "2026-12-04").includes("保有中のトヨタの決算が近い"), true);
  eq(bannerHTML(calEvents, calMarkets, openPos, "2026-12-03"), "");
  eq(bannerHTML(calEvents, calMarkets, [{ ...openPos[0], sell: { date: "2026-11-01" } }], "2026-12-04"), ""); // 決済済み
});

// ---- フェーズ7: 需給メモ ----
const sdCfg = { supply: { ratio_low: 1.0, sell_days_high: 2, buy_days_high: 5, ratio_high: 5.0, rising_weeks: 2, short_high: 50, short_jump_pt: 5, stale_days: 14 } };
test("同じ日付は置き換え、日付順に並べる", () => {
  const list = upsert(upsert([{ d: "2026-11-06", v: 1 }], { d: "2026-10-30", v: 2 }), { d: "2026-11-06", v: 3 });
  eq(list, [{ d: "2026-10-30", v: 2 }, { d: "2026-11-06", v: 3 }]);
  eq(removeDate(list, "2026-10-30"), [{ d: "2026-11-06", v: 3 }]);
});
test("25日平均出来高は、その日までの日足で計算する", () => {
  const t = Array.from({ length: 30 }, (_, i) => `2026-10-${String(i + 1).padStart(2, "0")}`);
  const chart = { t, v: t.map((_, i) => (i < 5 ? 1000 : 100)) };
  eq(avgVolume(chart, "2026-10-30"), 100);          // 6日目〜30日目
  eq(avgVolume(chart, "2026-10-25"), 1000 * 5 / 25 + 100 * 20 / 25);
  eq(avgVolume(chart, "2026-10-10"), null);          // 25日分ない
  eq(avgVolume(null, "2026-10-30"), null);
});
const wk = (d, buy, sell, vol) => ({ d, buy, sell, ...(vol ? { vol } : {}) });
test("信用倍率と前週比", () => {
  const st = marginState([wk("2026-10-30", 1000, 500), wk("2026-11-06", 1200, 400)], sdCfg, "2026-11-10");
  eq([st.ratio, Math.round(st.buyChange), Math.round(st.sellChange), st.latest.d], [3, 20, -20, "2026-11-06"]);
  eq(marginState([], sdCfg, "2026-11-10"), null);
});
test("買い残が多く増加中なら「戻り売りが出やすい」（出来高の日数で判定）", () => {
  const up = [wk("2026-10-23", 400, 100, 100), wk("2026-10-30", 450, 100, 100), wk("2026-11-06", 500, 100, 100)];
  eq(marginState(up, sdCfg, "2026-11-10").signals.map((g) => g.key), ["overhang"]);            // 5日分ちょうど・2週連続増加
  eq(marginState(up.slice(1), sdCfg, "2026-11-10").signals, []);                                 // 増加が1週だけ
  const flat = [wk("2026-10-23", 500, 100, 100), wk("2026-10-30", 450, 100, 100), wk("2026-11-06", 500, 100, 100)];
  eq(marginState(flat, sdCfg, "2026-11-10").signals, []);
  const light = [wk("2026-10-23", 100, 100, 100), wk("2026-10-30", 200, 100, 100), wk("2026-11-06", 300, 100, 100)];
  eq(marginState(light, sdCfg, "2026-11-10").signals, []);                                       // 3日分で少ない
});
test("出来高が分からなければ信用倍率で「買い残が多い」を判定する", () => {
  const up = [wk("2026-10-23", 300, 100), wk("2026-10-30", 400, 100), wk("2026-11-06", 500, 100)];
  eq(marginState(up, sdCfg, "2026-11-10").signals.map((g) => g.key), ["overhang"]);  // 5倍ちょうど
});
test("信用倍率が低い、または売り残が多いと「買い戻しが入りやすい」", () => {
  eq(marginState([wk("2026-11-06", 100, 100)], sdCfg, "2026-11-10").signals.map((g) => g.key), ["squeeze"]);   // 1倍ちょうど
  eq(marginState([wk("2026-11-06", 300, 200, 100)], sdCfg, "2026-11-10").signals.map((g) => g.key), ["squeeze"]); // 売り残2日分
  eq(marginState([wk("2026-11-06", 300, 100, 100)], sdCfg, "2026-11-10").signals, []);
  eq(marginState([wk("2026-11-06", 300, 0)], sdCfg, "2026-11-10").ratio, null);   // 売り残ゼロ
});
test("入力から日数がたつと「入力が古い」", () => {
  eq(marginState([wk("2026-11-06", 300, 100)], sdCfg, "2026-11-20").stale, false);
  eq(marginState([wk("2026-11-06", 300, 100)], sdCfg, "2026-11-21").stale, true);
});
test("空売り比率: 高い・急上昇", () => {
  const base = ["01", "02", "03", "04", "05"].map((d) => ({ d: `2026-11-${d}`, v: 40 }));
  const st = shortRatioState([...base, { d: "2026-11-06", v: 45 }], sdCfg, "2026-11-06");
  eq([st.avg, st.jump, st.high], [40, true, false]);
  eq(shortRatioState([...base, { d: "2026-11-06", v: 44.9 }], sdCfg, "2026-11-06").jump, false);
  eq(shortRatioState([{ d: "2026-11-06", v: 50 }], sdCfg, "2026-11-06").high, true);
  eq(shortRatioState([], sdCfg, "2026-11-06"), null);
});
test("投資部門別: 直近4週の合計（空欄は数えない）", () => {
  const list = [
    { d: "2026-10-09", foreign: 9999, individual: 1 },
    { d: "2026-10-16", foreign: 100, individual: -50, trust: null },
    { d: "2026-10-23", foreign: -300, individual: 200, trust: 10 },
    { d: "2026-10-30", foreign: 50, individual: null, trust: 20 },
    { d: "2026-11-06", foreign: 25, individual: -10, trust: null },
  ];
  const f = flowSummary(list, 4);
  eq([f.weeks, f.from, f.foreign, f.individual, f.trust], [4, "2026-10-16", -125, 140, 30]);
  eq(flowSummary([], 4), null);
});
test("直近の金曜日", () => {
  eq(lastFriday("2026-11-13"), "2026-11-13");  // 金曜
  eq(lastFriday("2026-11-15"), "2026-11-13");  // 日曜
  eq(lastFriday("2026-11-19"), "2026-11-13");  // 木曜
});

// ---- フェーズ8B: カレンダーの決算 ----
test("決算に会社名とコードを出し、詳細画面へのリンクを付ける", () => {
  const found = earningsEvents(calMarkets, calMomentum, openPos, "2026-12-01", "2026-12-31");
  eq(found.find((e) => e.code === "7203").href, "#jp/7203");     // 逆張りの対象 → 逆張りの詳細
  eq(found.find((e) => e.code === "8035").href, "#jp/m/8035");   // 順張りだけ → 順張りの詳細
  eq(found.find((e) => e.code === "AAPL").href, "#us/AAPL");
  eq(earningLink({ name: "Apple", code: "AAPL", href: "#us/AAPL", held: false }), '<a href="#us/AAPL">Apple（AAPL）</a>');
  eq(earningLink({ name: "トヨタ", code: "7203", href: "#jp/7203", held: true }), '<span class="held-mark">保有中</span><b><a href="#jp/7203">トヨタ（7203）</a></b>');
  eq(earningLink({ name: "A&B", code: "X", href: null, held: false }), "A&amp;B（X）");
});
test("決算を市場とコード・会社名で絞り込む", () => {
  const list = [{ market: "jp", code: "7203", name: "トヨタ自動車" }, { market: "us", code: "AAPL", name: "Apple" }, { market: "jp", code: "6758", name: "ソニー" }];
  eq(filterEarnings(list, { market: "all", query: "" }).length, 3);
  eq(filterEarnings(list, { market: "jp", query: "" }).map((e) => e.code), ["7203", "6758"]);
  eq(filterEarnings(list, { market: "all", query: "aap" }).map((e) => e.code), ["AAPL"]);
  eq(filterEarnings(list, { market: "all", query: "トヨタ" }).map((e) => e.code), ["7203"]);
  eq(filterEarnings(list, { market: "us", query: "7203" }), []);
});

// ---- 市場の健康状態の補足 ----
test("基準の指数が調整・反発のときだけ、エントリー候補に補足を出す", () => {
  const card = (state) => ({ indices: [{ name: "日経平均", state }, { name: "TOPIX", state: "uptrend" }] });
  setHealthStudy("t1", { contrarian: { entry_trades: { any: { all: { mean: 1.1, n: 2892 } }, corr_rally: { all: { mean: 1.71, n: 1317 } } } } });
  setHealth("t1", card("uptrend"));
  eq(entrySupplement("t1"), null);
  setHealth("t1", card("pressure"));
  eq(entrySupplement("t1"), null);
  setHealth("t1", card("rally"));
  const sup = entrySupplement("t1");
  eq(sup.title, "市場の補足：日経平均が「反発（FTD待ち）」");
  eq(sup.text.includes("+1.10%") && sup.text.includes("+1.71%") && sup.text.includes("1,317回"), true);
  eq(sup.text.includes("候補の判定には使っていません"), true);
  setHealth("t1", card("correction"));
  eq(entrySupplement("t1").short, "調整・反発中の候補");
});
test("検証の結果がなくても補足は出し、データがなければ出さない", () => {
  setHealth("t2", { indices: [{ name: "S&P 500", state: "correction" }] });
  eq(entrySupplement("t2").text.startsWith("過去10年の検証では、この局面"), true);
  eq(entrySupplement("t3"), null);
});

// ---- フェーズ9A: 手法の管理 ----
const method = (rules = {}, extra = {}) => ({ id: "x", name: "自作", linked: null, rules: { entry: "", take: "", stop: "", holding: "", earnings: "", checklist: [], ...rules }, ...extra });

test("初期の手法は7つで、ちょる子式・ミネルヴィニ式だけがアプリのルールと連動する", () => {
  eq(DEFAULT_METHODS.map((m) => m.name), ["ちょる子式の逆張り", "ミネルヴィニ式の順張り", "長期投資・積立", "配当・優待", "決算・ニュース・イベント狙い", "自己流（その他）", "手法なし（その場の判断）"]);
  eq(DEFAULT_METHODS.filter((m) => m.linked).map((m) => m.id), ["choruko", "minervini"]);
});
test("ルールが1つもない手法は「ルール未設定」、どれか1つでもあればルールあり", () => {
  eq(hasRules(method()), false);
  eq(ruleSummary(method()), "ルール未設定");
  eq(hasRules(method({ checklist: ["  "] })), false);
  eq(hasRules(method({ checklist: ["決算前に手仕舞う"] })), true);
  eq(hasRules(method({ earnings: "avoid" })), true);
  eq(hasRules(method({ take: "+10%で利確" })), true);
  eq(ruleSummary(method({ take: "+10%で利確", checklist: ["損失は1%まで"] })), "利確: +10%で利確。守りたいルール: 損失は1%まで");
  eq(hasRules(DEFAULT_METHODS[0]), true);
});
test("手法の入力チェック: 名前は必須、同じ名前は不可（削除済みは除く）", () => {
  eq(validateMethod(method({}, { name: " " })).length, 1);
  eq(validateMethod(method({}, { name: "長期" }), [{ id: "y", name: "長期", deleted: false }]), ["同じ名前の手法があります。"]);
  eq(validateMethod(method({}, { name: "長期" }), [{ id: "y", name: "長期", deleted: true }]), []);
  eq(validateMethod(method({ earnings: "maybe" })).length, 1);
});
test("既存の記録の移行: 買った理由から手法を決め、理由は残す。2回目は何もしない", () => {
  eq(methodForReason("c1", "contrarian"), "choruko");
  eq(methodForReason("c3", undefined), "choruko");
  eq(methodForReason("mo", "momentum"), "minervini");
  eq(methodForReason("theme", "momentum"), "minervini");
  eq(methodForReason("theme", "contrarian"), "choruko");
  eq(methodForReason("theme", undefined), "choruko");
  const old = [{ id: "a", reason: "c2" }, { id: "b", reason: "theme", kind: "momentum" }, { id: "c", reason: "mo", methodId: "own" }];
  const first = migratePositions(old);
  eq(first.changed, 2);
  eq(first.positions.map((p) => [p.methodId, p.reason]), [["choruko", "c2"], ["minervini", "theme"], ["own", "mo"]]);
  eq(old[0].methodId, undefined); // 元の配列は変えない
  eq(migratePositions(first.positions).changed, 0);
});
test("手法の途中変更（すり替え）を記録する", () => {
  const pos = { id: "a", buyDate: "2026-11-01", methodId: "choruko" };
  eq(switched(pos), false);
  eq(currentMethodId(pos), "choruko");
  const next = switchMethod(pos, "longterm", "2026-11-10", " 下がったので長期に ");
  eq(next.methodLog, [{ date: "2026-11-10", from: "choruko", to: "longterm", note: "下がったので長期に" }]);
  eq([currentMethodId(next), switched(next), next.methodId], ["longterm", true, "choruko"]);
  eq(switched(switchMethod(next, "choruko", "2026-11-12")), true); // 元に戻しても「変えた」
  for (const [to, date] of [["longterm", "2026-11-11"], ["", "2026-11-11"], ["own", "2026-10-01"], ["own", ""]]) {
    let threw = false;
    try { switchMethod(next, to, date); } catch { threw = true; }
    eq(threw, true);
  }
});
test("決済のルール確認: 未登録の手法は判定なし、決算は「またがない」と決めたときだけ", () => {
  eq(applicableViolations(method()), []);
  eq(applicableViolations(method({ take: "x" })), ["switch", "ignoredStop", "noMemo"]);
  eq(applicableViolations(method({ earnings: "avoid" })), ["earnings", "switch", "ignoredStop", "noMemo"]);
  eq(applicableViolations(method({ earnings: "ok" })), ["switch", "ignoredStop", "noMemo"]);
  eq(applicableViolations(DEFAULT_METHODS[0])[0], "earnings");
  eq(checklistOf(method({ checklist: [" a ", "", "b"] })), ["a", "b"]);
  eq(checklistOf(null), []);
});
test("削除した手法も名前は残り、選択肢からは外れる", () => {
  const list = [{ id: "a", name: "A", order: 1, deleted: false }, { id: "b", name: "B", order: 0, deleted: true }, { id: "c", name: "C", order: 0, deleted: false }];
  eq(methodName(list, "b"), "B（削除済み）");
  eq(methodName(list, "zz"), "（不明な手法）");
  eq(activeMethods(list).map((m) => m.id), ["c", "a"]);
});
test("その他の手法: 計画の利確目標と損切り価格で判定し、なければ自分で判断", () => {
  const base = { reason: "other", buyPrice: 100 };
  const p1 = exitPlan({ ...base, plan: { take: "+10%", target: 110 }, stop: 95 }, stock(111), cfg, "2026-11-20");
  eq([p1.take.level, p1.take.hit, p1.stop.level, p1.stop.hit], [110, true, 95, false]);
  eq(exitPlan({ ...base, stop: 95 }, stock(94), cfg, "2026-11-20").stop.hit, true);
  const p2 = exitPlan(base, null, cfg, "2026-11-20");
  eq([p2.take.manual, p2.stop.manual, p2.take.hit], [true, true, null]);
  eq(reasonLabel("other", cfg), "手法のルールと自分の計画");
});
test("その他の手法では理由メモは任意。ちょる子式は今までどおり必須", () => {
  const p = { buyDate: "2026-11-01", buyPrice: 100, qty: 1, memo: { why: "", basis: "", lose: "" } };
  eq(validatePosition({ ...p, reason: "other" }), []);
  eq(validatePosition({ ...p, reason: "c2" }).length, 3);
});
test("守りたいルールを守れなかった項目もルール違反に数える", () => {
  eq(hasViolation({ violations: { earnings: false }, checks: [{ text: "a", kept: true }] }), false);
  eq(hasViolation({ violations: {}, checks: [{ text: "a", kept: false }] }), true);
});
test("決済時に「違う考え方で持ち続けた」と答えたら、すり替えの違反に自動でチェック", () => {
  const pos = { buyDate: "2026-11-01", memo: { why: "a", basis: "b", lose: "c" } };
  eq(autoViolations(pos, { date: "2026-11-10", reason: "利確（ルールどおり）", methodHeld: "changed" }).switch, true);
  eq(autoViolations(pos, { date: "2026-11-10", reason: "利確（ルールどおり）", methodHeld: "same" }).switch, null);
});
test("成績の取引に手法と途中変更の有無が入る", () => {
  const p = { market: "jp", buyDate: "2026-11-01", buyPrice: 100, qty: 1, methodId: "own", methodLog: [{ to: "none" }], sell: { date: "2026-11-05", price: 110 } };
  const t = tradeOf(p, 150);
  eq([t.methodId, t.switched], ["own", true]);
  eq(tradeOf({ ...p, methodLog: [], sell: { ...p.sell, methodHeld: "changed" } }, 150).switched, true);
  eq(tradeOf({ ...p, methodLog: [] }, 150).switched, false);
});

atest("手法: 初回だけ初期の7つを入れ、削除しても入れ直さない", async () => {
  db.useDatabase(`test-${Date.now()}-a`);
  resetMethodsCache();
  eq((await loadMethods()).length, 7);
  await deleteMethod("none");
  const again = await loadMethods();
  eq(again.length, 7);
  eq(again.find((m) => m.id === "none").deleted, true);
  eq(activeMethods(methodsCache()).length, 6);
});
atest("手法: 追加・編集・並べ替え", async () => {
  db.useDatabase(`test-${Date.now()}-b`);
  const all = await loadMethods();
  await saveMethod({ id: "mine", name: " 押し目買い ", linked: null, order: 7, deleted: false, rules: { entry: "", take: "", stop: "", holding: "", earnings: "", checklist: [" 1%まで ", ""] } }, all);
  const saved = (await loadMethods()).find((m) => m.id === "mine");
  eq([saved.name, saved.rules.checklist], ["押し目買い", ["1%まで"]]);
  let threw = false;
  try { await saveMethod({ ...saved, id: "other", name: "押し目買い" }, await loadMethods()); } catch { threw = true; }
  eq(threw, true);
  await moveMethod("minervini", -1);
  eq(activeMethods(methodsCache()).slice(0, 2).map((m) => m.id), ["minervini", "choruko"]);
});
atest("バックアップ: 手法・日記・画像を含めて元に戻る。画像なしを選ぶと画像は入らない", async () => {
  db.useDatabase(`test-${Date.now()}-c`);
  await loadMethods();
  store.set("positions", [{ id: "p1", methodId: "own" }]);
  await db.put("trades", { id: "p1", mood: "焦り" });
  await db.put("images", { id: "img1", tradeId: "p1", type: "image/png", data: new Uint8Array([1, 2, 250]).buffer });
  const withImages = JSON.parse(JSON.stringify(await exportBackup({ images: true })));
  const noImages = JSON.parse(JSON.stringify(await exportBackup({ images: false })));
  eq([withImages.version, withImages.imagesIncluded, withImages.diary.images.length, withImages.diary.methods.length], [2, true, 1, 7]);
  eq([noImages.imagesIncluded, "images" in noImages.diary], [false, false]);
  // 全部消してから、画像ありのファイルで戻す
  for (const name of db.STORES) await db.clear(name);
  store.set("positions", []);
  await importBackup(withImages);
  eq(store.get("positions"), [{ id: "p1", methodId: "own" }]);
  eq((await db.get("trades", "p1")).mood, "焦り");
  const img = await db.get("images", "img1");
  eq([img.type, [...new Uint8Array(img.data)]], ["image/png", [1, 2, 250]]);
  // 画像なしのファイルを読み込んでも、今ある画像は残る
  await db.put("trades", { id: "p1", mood: "落ち着き" });
  await importBackup(noImages);
  eq((await db.get("trades", "p1")).mood, "焦り");
  eq(Boolean(await db.get("images", "img1")), true);
});
atest("バックアップ: 日記のない古いファイルでは手法・日記を残す。壊れたファイルは断る", async () => {
  db.useDatabase(`test-${Date.now()}-d`);
  await loadMethods();
  await db.put("daily", { id: "2026-11-20", note: "見送り" });
  store.set("positions", [{ id: "now" }]);
  await importBackup({ app: "stock-screener", version: 1, data: { positions: [{ id: "old" }] } });
  eq(store.get("positions"), [{ id: "old" }]);
  eq((await db.get("daily", "2026-11-20")).note, "見送り");
  eq((await db.getAll("methods")).length, 7);
  for (const bad of [{ app: "stock-screener", data: {}, diary: "x" }, { app: "stock-screener", data: {}, diary: { daily: [{ note: "idなし" }] } }, { app: "stock-screener", data: {}, diary: { unknown: [] } }]) {
    let threw = false;
    try { await importBackup(bad); } catch { threw = true; }
    eq(threw, true);
  }
  eq(store.get("positions"), [{ id: "old" }]);
  store.remove("positions");
});

// ---- トレード日記（フェーズ9B） ----
test("日記: タグは区切り文字をまとめて読み、重複と # を除く", () => {
  eq(parseTags("#半導体, 押し目、半導体　決算"), ["半導体", "押し目", "決算"]);
  eq(parseTags(""), []);
});
test("日記: その日の環境とシグナルを記録し、対象外の銘柄は空にする", () => {
  const env = envSnapshot({
    date: "2026-11-20",
    regime: { latest: { date: "2026-11-19", regime: "uptrend" } },
    health: { indices: [{ name: "日経平均", state: "uptrend" }] },
    stock: { conds: [1, 3], entry: true, reversal: [], warnings: ["two_black"] },
    momentum: { passed: false, count: 6, rs: 85, vcp: { status: "breakout" } },
  });
  eq([env.regime.key, env.regime.asOf, env.health[0].name, env.inUniverse], ["uptrend", "2026-11-19", "日経平均", true]);
  eq(env.signals.slice(0, 2), ["条件1", "条件3"]);
  eq(env.signals.includes("トレンドテンプレート 6/8") && env.signals.includes("RS 85") && env.signals.includes("VCP ブレイクアウト"), true);
  eq(env.signals.some((x) => x.startsWith("警戒: ")), true);
  const none = envSnapshot({ date: "2026-11-20" });
  eq([none.regime, none.health, none.signals, none.inUniverse], [null, [], [], false]);
  eq(envText(none), "シグナル: アプリの対象外");
  eq(envText(null), "記録なし");
});
test("日記: 利確目標は条件1なら登録時の水準、それ以外は計画の価格", () => {
  eq(targetOf({ reason: "c1", target: 120, plan: { target: 999 } }), 120);
  eq(targetOf({ reason: "other", plan: { target: 150 } }), 150);
  eq(targetOf({ reason: "mo" }), null);
});
const diaryPositions = [
  { id: "a", code: "7203", name: "トヨタ", market: "jp", methodId: "choruko", buyDate: "2026-11-01", memo: { why: "急落" }, sell: { date: "2026-11-10", note: "早売り" } },
  { id: "b", code: "", name: "小型株X", market: "jp", methodId: "own", manual: true, buyDate: "2026-11-05", memo: {} },
  { id: "c", code: "AAPL", name: "Apple", market: "us", methodId: "minervini", buyDate: "2026-10-01", sell: { date: "2026-11-12" } },
];
const diaryTrades = [
  { id: "a", mood: "焦り", confidence: 2, tags: ["反発"], notes: [{ id: "n1", date: "2026-11-03", text: "決算が近い" }], review: { at: "x", good: "損切りが早い" } },
  { id: "b", mood: "落ち着き", tags: [], notes: [] },
];
const diaryDailies = [{ id: "2026-11-10", text: "指数は反発", skipped: [{ code: "6758", name: "ソニー", reason: "高値圏" }], tags: ["見送り"], mood: "退屈" }];
test("日記: 振り返り待ちは、決済済みで振り返りがないものだけ", () => {
  eq(pendingReviews(diaryPositions, diaryTrades).map((p) => p.id), ["c"]);
});
test("日記: 時系列は新しい順に、買い・メモ・決済・日々の日記を並べる", () => {
  const list = timeline(diaryPositions, diaryTrades, diaryDailies);
  eq(list.map((e) => `${e.date}:${e.type}`), ["2026-11-12:sell", "2026-11-10:daily", "2026-11-10:sell", "2026-11-05:buy", "2026-11-03:note", "2026-11-01:buy", "2026-10-01:buy"]);
  eq(list.find((e) => e.type === "sell" && e.posId === "a").reviewed, true);
  eq(list.find((e) => e.type === "sell" && e.posId === "c").reviewed, false);
});
test("日記: キーワード・銘柄・手法・タグで絞り込む", () => {
  const list = timeline(diaryPositions, diaryTrades, diaryDailies);
  eq(filterTimeline(list, { query: "決算" }).map((e) => e.type), ["note"]);
  eq(filterTimeline(list, { code: "7203" }).length, 3);
  eq(filterTimeline(list, { code: "ソニー" }).map((e) => e.type), ["daily"]);
  eq(filterTimeline(list, { methodId: "minervini" }).map((e) => e.posId), ["c", "c"]);
  eq(filterTimeline(list, { tag: "見送り" }).map((e) => e.type), ["daily"]);
  eq(filterTimeline(list, { query: "焦り 急落" }).map((e) => e.type), ["buy"]);
});
test("日記: カレンダーは月曜始まりで、日ごとの件数を数える", () => {
  const list = timeline(diaryPositions, diaryTrades, diaryDailies);
  const weeks = monthGrid("2026-11", list);
  eq(weeks[0].slice(0, 7).map((c) => c && c.day), [null, null, null, null, null, null, 1]); // 2026-11-01 は日曜
  const all = weeks.flat().filter(Boolean);
  eq([all.length, all.find((c) => c.date === "2026-11-10").count, all.find((c) => c.date === "2026-11-02").count], [30, 2, 0]);
  eq(weeks.every((w) => w.length === 7), true);
  eq([shiftMonth("2026-01", -1), shiftMonth("2026-12", 1)], ["2025-12", "2027-01"]);
});
test("日記: 見送った銘柄のその後の値動き。値段がなければ出さない", () => {
  eq(skippedMove({ closeAtNote: 1000 }, { close: 1100, date: "2026-11-20" }), { from: 1000, now: 1100, asOf: "2026-11-20", changePct: 10.000000000000009 });
  eq(skippedMove({ name: "対象外" }, { close: 100 }), null);
  eq(skippedMove({ closeAtNote: 1000 }, null), null);
});
test("日記: 入力チェック（日々の日記・振り返り）", () => {
  eq(validateDaily({ id: "2026-11-10", mood: "退屈", ruleKept: "yes" }), []);
  eq(validateDaily({ id: "", mood: "怒り", skipped: [{ reason: "x" }] }).length, 3);
  eq(validateReview({ asPlanned: "partial", mood: "不安" }), []);
  eq(validateReview({}).length, 1);
});
atest("日記: 取引の日記に、メモの追加・削除と振り返りを保存する", async () => {
  db.useDatabase(`test-${Date.now()}-e`);
  eq(await getTrade("p1"), { id: "p1", notes: [], tags: [] });
  await saveTrade({ id: "p1", mood: "欲", confidence: 4, tags: ["x"] });
  await addNote("p1", "2026-11-05", "  出来高が減った ");
  await addNote("p1", "2026-11-03", "様子見");
  let t = await getTrade("p1");
  eq([t.mood, t.notes.map((n) => n.text)], ["欲", ["様子見", "出来高が減った"]]);
  await deleteNote("p1", t.notes[0].id);
  let threw = false;
  try { await addNote("p1", "2026-11-05", " "); } catch { threw = true; }
  eq(threw, true);
  threw = false;
  try { await saveReview("p1", { asPlanned: "たぶん" }); } catch { threw = true; }
  eq(threw, true);
  await saveReview("p1", { asPlanned: "no", improve: "損切りが遅い", mood: "不安" });
  t = await getTrade("p1");
  eq([t.notes.length, t.review.asPlanned, t.review.improve, Boolean(t.review.at), t.mood], [1, "no", "損切りが遅い", true, "欲"]);
  eq(pendingReviews([{ id: "p1", sell: { date: "2026-11-10" } }], await allTrades()), []);
});
atest("日記: 画像は取引ごとに保存し、取引を消すと日記と画像も消える", async () => {
  db.useDatabase(`test-${Date.now()}-f`);
  await saveTrade({ id: "p1", mood: "欲" });
  await addImage("p1", { type: "image/jpeg", data: new Uint8Array([1, 2, 3]).buffer });
  await addImage("p2", { type: "image/jpeg", data: new Uint8Array([9]).buffer });
  let threw = false;
  try { await addImage("p1", { type: "image/jpeg", data: new ArrayBuffer(0) }); } catch { threw = true; }
  eq(threw, true);
  eq((await imagesOf("p1")).map((x) => [...new Uint8Array(x.data)]), [[1, 2, 3]]);
  await deleteTradeDiary("p1");
  eq([await db.get("trades", "p1"), (await imagesOf("p1")).length, (await imagesOf("p2")).length], [undefined, 0, 1]);
});
atest("日記: 日々の日記を保存・削除する（画像も消える）", async () => {
  db.useDatabase(`test-${Date.now()}-g`);
  await saveDaily({ id: "2026-11-10", mood: "退屈", ruleKept: "none", text: "見送り", skipped: [{ market: "jp", code: "6758", closeAtNote: 3000 }] });
  await addImage("2026-11-10", { type: "image/png", data: new Uint8Array([5]).buffer });
  eq((await getDaily("2026-11-10")).skipped[0].closeAtNote, 3000);
  let threw = false;
  try { await saveDaily({ id: "11/10" }); } catch { threw = true; }
  eq(threw, true);
  await deleteDaily("2026-11-10");
  eq([await getDaily("2026-11-10"), (await imagesOf("2026-11-10")).length], [undefined, 0]);
});

// ---- アドバイス（フェーズ9C） ----
// 決済済みの取引を作る。ret は損益率（%）、days は保有日数
let advSeq = 0;
function advPos({ method = "choruko", ret = 5, days = 5, buy = "2026-01-05", mood = null, confidence = null, target = null, viol = false, switched = false, qty = 100, regime = null } = {}) {
  const id = `adv${++advSeq}`;
  const buyDate = buy;
  const d = new Date(`${buy}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  const pos = {
    id, market: "jp", code: "1", name: "x", methodId: method, buyDate, buyPrice: 1000, qty, reason: target ? "other" : "c2",
    plan: target ? { target } : undefined,
    sell: { date: d.toISOString().slice(0, 10), price: 1000 * (1 + ret / 100), fee: 0, reason: "x", violations: viol ? { earnings: true } : {}, methodHeld: switched ? "changed" : "same" },
  };
  const journal = { id, mood, confidence, env: regime ? { regime: { key: regime, label: regime === "up" ? "上昇" : "下落" } } : null };
  return { pos, journal };
}
const advBuild = (list) => adviceTrades(list.map((x) => x.pos), list.map((x) => x.journal), 150);
const advDays = (start, step) => { const d = new Date(`${start}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + step); return d.toISOString().slice(0, 10); };

test("アドバイス: config の diary がなければ初期値を使い、ある値だけ上書きする", () => {
  eq(diaryConfig(null).advice.min_trades, DIARY_DEFAULTS.advice.min_trades);
  const c = diaryConfig({ diary: { advice: { min_trades: 8 }, ai_sites: [{ name: "X", url: "https://x.example/" }, { name: "bad", url: "javascript:alert(1)" }] } });
  eq([c.advice.min_trades, c.advice.reliable_trades, c.ai_sites.map((s) => s.name)], [8, DIARY_DEFAULTS.advice.reliable_trades, ["X"]]);
});
test("アドバイス: 取引に日記の気分・自信度・環境と、利確目標の手前で売ったかを合わせる", () => {
  const [t] = advBuild([advPos({ mood: "焦り", confidence: 4, target: 1200, ret: 10, regime: "up" })]);
  eq([t.mood, t.confidence, t.regime, t.target, t.beforeTarget, t.invest], ["焦り", 4, "up", 1200, true, 100000]);
  eq(evidence([t]), "勝率100%（1件、損益+10,000円）");
});
test("アドバイス: 件数が少ない切り口は出さない（最低件数は仮置き）", () => {
  const list = advBuild([advPos({ method: "own", ret: -5 }), advPos({ method: "own", ret: -5 }), advPos({ ret: 5 }), advPos({ ret: 5 })]);
  eq(findPatterns(list).filter((p) => p.key.startsWith("method:")).length, 0);
});
test("アドバイス: 手法別の得意・苦手を、件数・勝率・損益つきで出す。10件未満は参考値", () => {
  const list = advBuild([
    ...Array.from({ length: 6 }, (_, i) => advPos({ method: "minervini", ret: i < 5 ? 8 : -4, buy: advDays("2026-01-05", i * 7) })),
    ...Array.from({ length: 6 }, (_, i) => advPos({ method: "none", ret: i < 1 ? 3 : -6, buy: advDays("2026-01-06", i * 7) })),
  ]);
  const ps = findPatterns(list, { nameOf: (id) => ({ minervini: "ミネルヴィニ式", none: "手法なし" })[id] });
  const good = ps.find((p) => p.key === "method:minervini"), bad = ps.find((p) => p.key === "method:none");
  eq([good.tone, good.title, good.few], ["good", "得意な手法: ミネルヴィニ式", true]);
  eq(good.fact.startsWith("勝率83%（6件、損益+"), true);
  eq([bad.tone, bad.title], ["bad", "「手法なし」の取引は成績が悪い"]);
});
test("アドバイス: 損切りの遅れ（負けを勝ちより長く持つ）", () => {
  const list = advBuild([
    ...Array.from({ length: 3 }, (_, i) => advPos({ ret: 5, days: 4, buy: advDays("2026-02-02", i * 7) })),
    ...Array.from({ length: 3 }, (_, i) => advPos({ ret: -5, days: 12, buy: advDays("2026-02-03", i * 7) })),
  ]);
  const p = findPatterns(list).find((x) => x.key === "late-stop");
  eq(p.fact, "負けトレードの平均保有日数は12日（3件、損益−15,000円）、勝ちトレードは4日（3件）。");
  const even = advBuild([...Array.from({ length: 3 }, () => advPos({ ret: 5, days: 10 })), ...Array.from({ length: 3 }, () => advPos({ ret: -5, days: 10 }))]);
  eq(findPatterns(even).some((x) => x.key === "late-stop"), false);
});
test("アドバイス: 利確目標の手前で売ることが多い", () => {
  const list = advBuild(Array.from({ length: 5 }, (_, i) => advPos({ method: "own", ret: 5, target: i < 4 ? 1100 : 1040, buy: advDays("2026-03-02", i * 7) })));
  const p = findPatterns(list).find((x) => x.key === "early-take");
  eq(p.fact.startsWith("利確目標を決めていた勝ちトレード5件のうち4件（80%）"), true);
});
test("アドバイス: 連敗の直後の取引（成績とロット）", () => {
  const seq = [];
  // 負け2つ → 直後に大きいロットで買って負け、を繰り返す
  for (let k = 0; k < 5; k++) {
    const base = advDays("2026-01-05", k * 30);
    seq.push(advPos({ ret: -3, days: 1, buy: base }), advPos({ ret: -3, days: 1, buy: advDays(base, 2) }), advPos({ ret: -5, days: 1, buy: advDays(base, 5), qty: 300 }));
    seq.push(advPos({ ret: 6, days: 1, buy: advDays(base, 10) }), advPos({ ret: 6, days: 1, buy: advDays(base, 12) }));
  }
  const list = advBuild(seq);
  eq(streakBefore(list, list[2]), 2);
  const p = findPatterns(list).find((x) => x.key === "after-streak");
  eq(p.fact.includes("倍です"), true);
});
test("アドバイス: 気分・自信度・すり替え・ルール違反のコスト", () => {
  const list = advBuild([
    ...Array.from({ length: 5 }, (_, i) => advPos({ mood: "焦り", confidence: 5, ret: -4, viol: i < 3, switched: true, buy: advDays("2026-04-01", i * 7) })),
    ...Array.from({ length: 5 }, (_, i) => advPos({ mood: "落ち着き", confidence: 3, ret: 4, buy: advDays("2026-04-02", i * 7) })),
  ]);
  const ps = findPatterns(list, { nameOf: () => "ちょる子式" });
  const keys = ps.map((p) => p.key);
  eq(["mood:焦り", "confidence:high", "switch", "violation-cost"].every((k) => keys.includes(k)), true);
  eq(ps.find((p) => p.key === "violation-cost").fact.startsWith("違反のあった取引は3件（ちょる子式 3件・損益−12,000円）。"), true);
  // 実額を出さないとき（AIへの書き出し）は損益率で書く
  const noMoney = findPatterns(list, { nameOf: () => "ちょる子式", money: false });
  eq(noMoney.every((p) => !/円/.test(p.fact)), true);
  eq(noMoney.find((p) => p.key === "violation-cost").fact.startsWith("違反のあった取引は3件（ちょる子式 3件・平均損益率−4.0%）。"), true);
});
test("アドバイス: 見送りの精度", () => {
  const skips = Array.from({ length: 6 }, (_, i) => ({ closeAtNote: 100, now: i < 4 ? 90 : 110 }));
  const p = findPatterns([], { skips }).find((x) => x.key === "skip");
  eq(p.fact, "見送った銘柄6件のうち、その後に下がったのは4件（67%）。平均の値動きは-3.3%。");
});
test("アドバイス: 週は月曜始まり、月は1日〜末日。前後に動かせる", () => {
  eq(weekStart("2026-12-02"), "2026-11-30");
  eq(periodRange("week", "2026-12-02"), { from: "2026-11-30", to: "2026-12-06", label: "11/30〜12/6の週" });
  eq(periodRange("month", "2026-02"), { from: "2026-02-01", to: "2026-02-28", label: "2026年2月" });
  eq([shiftPeriod("week", "2026-12-02", -1), shiftPeriod("month", "2026-01", -1)], ["2026-11-23", "2025-12"]);
});
test("アドバイス: ふりかえりは期間の決済・守れたルール・パターン3つまで・次に意識すること1つ", () => {
  const items = Array.from({ length: 6 }, (_, i) => advPos({ ret: i < 1 ? 5 : -5, days: i < 1 ? 2 : 9, buy: advDays("2026-05-04", i) }));
  items[5].pos.sell.checks = [{ text: "決算前に手仕舞う", kept: false }, { text: "損失は1%まで", kept: true }];
  const list = advBuild(items);
  const r = periodReview(list, periodRange("month", "2026-05"), { dailies: [{ id: "2026-05-10", ruleKept: "yes" }, { id: "2026-06-01", ruleKept: "no" }] });
  eq([r.total.n, r.rules.map((x) => `${x.text}:${x.kept}/${x.total}`), r.ruleDays], [6, ["決算前に手仕舞う:0/1", "損失は1%まで:1/1"], { kept: 1, broken: 0 }]);
  eq(r.patterns.length <= 3 && r.patterns.length > 0, true);
  eq(typeof r.next, "string");
  const empty = periodReview(list, periodRange("month", "2025-01"), {});
  eq([empty.total.n, empty.patterns.length, empty.next], [0, 0, null]);
});
test("アドバイス: 買う登録のときの注意は1行。目立って悪い気分を優先し、なければ手法の勝率", () => {
  const list = advBuild([
    ...Array.from({ length: 5 }, () => advPos({ method: "own", mood: "焦り", ret: -4 })),
    ...Array.from({ length: 5 }, () => advPos({ method: "own", mood: "落ち着き", ret: 4 })),
  ]);
  eq(entryCaution(list, { methodId: "own", mood: "焦り" }, { nameOf: () => "自己流" }), "「焦り」を選んだときの勝率は0%（5件、損益−20,000円）です。参考値です。");
  eq(entryCaution(list, { methodId: "own", mood: "落ち着き" }, { nameOf: () => "自己流" }), "「自己流」のときの勝率は50%（10件、損益0円）です。");
  eq(entryCaution(list, { methodId: "dividend" }), null);
  eq(methodRows(list, () => "自己流")[0].n, 10);
});

// ---- AIに相談（フェーズ9D） ----
const aiMethods = [
  { id: "choruko", name: "ちょる子式の逆張り", rules: { take: "25日線で利確", checklist: ["決算前に手仕舞う"] } },
  { id: "longterm", name: "長期投資・積立", rules: {} },
];
const aiPositions = [
  { id: "q1", market: "jp", code: "7203", name: "トヨタ", methodId: "choruko", buyDate: "2026-11-02", buyPrice: 3000, qty: 100, stop0: 2900, reason: "c2",
    memo: { why: "急落した", basis: "乖離", lose: "続落" },
    sell: { date: "2026-11-09", price: 3150, fee: 0, reason: "利確（ルールどおり）", note: "", violations: {}, checks: [{ text: "決算前に手仕舞う", kept: false }] } },
  { id: "q2", market: "us", code: "VT", name: "全世界ETF", methodId: "longterm", manual: true, buyDate: "2026-11-05", buyPrice: 120, qty: 3.5, reason: "other",
    sell: { date: "2026-11-20", price: 114, fee: 0, reason: "損切り（ルールどおり）", noRules: true } },
  { id: "q3", market: "jp", code: "6758", name: "ソニー", methodId: "choruko", buyDate: "2026-09-01", buyPrice: 3500, qty: 100, reason: "c2", memo: {} },
];
const aiJournals = [{ id: "q1", mood: "焦り", confidence: 4, notes: [{ date: "2026-11-04", text: "出来高が減った" }], review: { asPlanned: "partial", improve: "早売り" } }];
const aiDailies = [{ id: "2026-11-10", mood: "退屈", ruleKept: "yes", text: "様子見", skipped: [{ name: "ソニー", reason: "高値圏" }] }, { id: "2026-10-01", text: "対象外の日" }];
const aiBase = { positions: aiPositions, journals: aiJournals, dailies: aiDailies, methods: aiMethods, from: "2026-11-01", to: "2026-11-30", usdjpy: 150, capitalJpy: 3000000 };

test("AIに相談: 期間と手法で絞る（期間中に買った・決済した取引）", () => {
  const all = selectRecords(aiBase);
  eq([all.positions.map((p) => p.id), all.closed.length, all.dailies.map((d) => d.id)], [["q1", "q2"], 2, ["2026-11-10"]]);
  eq(selectRecords({ ...aiBase, methodIds: ["longterm"] }).positions.map((p) => p.id), ["q2"]);
});
test("AIに相談: 相談文に指示・手法のルール（未設定の明記）・成績・質問が入る", () => {
  const text = buildConsult(aiBase);
  for (const part of ["個別銘柄の売買推奨ではなく、私の行動と手法の改善について答えてください", "- 長期投資・積立: ルール未設定", "利確: 25日線で利確", "## 手法別の成績", "## ルール違反", "## 感情・自信度との関係", "行動の改善点を3つ、具体的に", "手法ごとの向き不向き", "守れているルールと、崩れているルール"]) {
    if (!text.includes(part)) throw new Error(`「${part}」がありません`);
  }
  eq(text.includes("| 長期投資・積立 | 1 | ルール未設定 |"), true);
  eq(text.includes("| 決算前に手仕舞う | 0 | 1 |"), true);
});
test("AIに相談: 初期設定は金額を割合に変換し、実額（円・株数・買値）を入れない", () => {
  for (const length of ["short", "long"]) for (const format of ["md", "csv", "json"]) {
    const text = buildConsult({ ...aiBase, length, format });
    if (/\d円|"買値"|\| 買値 |買値,|"数量"|3,000,000|3000000/.test(text)) throw new Error(`${length}/${format} に実額があります`);
  }
  const long = buildConsult({ ...aiBase, length: "long" });
  eq(long.includes("| 2026-11-02 | トヨタ（7203） | 日本 | ちょる子式の逆張り | なし | 4 | 焦り | 2026-11-09 | 5% | 1.5 | 7 |"), true);
  eq(long.includes("資金に対する買い金額"), true);
  eq(long.includes("10%"), true); // 3000円×100株 ÷ 300万円
  const yen = buildConsult({ ...aiBase, length: "long", amounts: "yen" });
  eq(yen.includes("損益合計（円）") && yen.includes("15000円"), true);
});
test("AIに相談: 短い版には取引ごとの日記を入れず、詳しい版には入れる", () => {
  const short = buildConsult(aiBase), long = buildConsult({ ...aiBase, length: "long" });
  eq([short.includes("出来高が減った"), long.includes("出来高が減った"), long.includes("改善点: 早売り"), long.includes("様子見"), long.includes("対象外の日")], [false, true, true, true, false]);
  eq(charCount(long) > charCount(short), true);
});
test("AIに相談: CSV と JSON の形で書ける", () => {
  const csv = buildConsult({ ...aiBase, format: "csv" });
  eq(csv.includes("```csv\n区分,件数,勝率"), true);
  const json = buildConsult({ ...aiBase, format: "json", length: "long" });
  const data = JSON.parse(json.slice(json.indexOf("```json") + 7, json.lastIndexOf("```")));
  eq([data.期間.from, data.手法別.length, data.取引.length, data.日々の日記.length], ["2026-11-01", 2, 2, 1]);
});
test("AIに相談: 質問はテンプレートを差し替えられ、標準のテンプレートは3つ", () => {
  eq(DEFAULT_TEMPLATES.length, 3);
  eq(buildConsult({ ...aiBase, question: "自分の質問です" }).includes("## 質問\n自分の質問です"), true);
  eq(buildConsult({ ...aiBase, from: "2025-01-01", to: "2025-01-31" }).includes("（この期間の取引はありません）"), true);
});
atest("AIに相談: テンプレートと回答はブラウザ内に保存され、バックアップにも入る", async () => {
  db.useDatabase(`test-${Date.now()}-h`);
  await db.put("templates", { id: "tpl-x", name: "自分", text: "質問" });
  await db.put("answers", { id: "ans-x", site: "Claude", date: "2026-12-01", text: "回答" });
  const backup = await exportBackup({ images: false });
  eq([backup.diary.templates.length, backup.diary.answers[0].site], [1, "Claude"]);
});


// ---- 図鑑（フェーズ10A） ----
test("図鑑: id は重複せず、カテゴリと難易度は決まった値", () => {
  eq(new Set(ITEMS.map((it) => it.id)).size, ITEMS.length);
  const cats = CATEGORIES.map(([k]) => k);
  eq(ITEMS.filter((it) => !cats.includes(it.cat) || !LEVELS[it.level]).map((it) => it.id), []);
  eq(ITEMS.length >= 72, true);
});
test("図鑑: どの項目にも「ひとことで言うと」「見方」「注意点」があり、売買の合図か条件の説明がある", () => {
  const bad = ITEMS.filter((it) => !it.summary || !it.how?.length || !it.traps?.length || !(it.buy?.length || it.sell?.length || it.conds?.length));
  eq(bad.map((it) => it.id), []);
});
test("図鑑: 関連する項目・読む順番・サインからのリンク先がすべて存在する", () => {
  const broken = ITEMS.flatMap((it) => (it.links ?? []).filter((id) => !itemById(id)).map((id) => `${it.id}→${id}`));
  eq(broken, []);
  eq(READING_ORDER.filter((id) => !itemById(id)), []);
  eq(Object.entries(SIGNAL_ITEM).filter(([, id]) => !itemById(id)), []);
});
test("図鑑: アプリが出すサインには、すべて図鑑の項目がある", () => {
  const keys = [...Object.keys(REVERSAL), ...Object.keys(WARNING), ...Object.keys(OTHER).filter((k) => k !== "entry")];
  eq(keys.filter((k) => !SIGNAL_ITEM[k]), []);
});
test("図鑑: すべての模式図が数値の崩れなく描ける", () => {
  const bad = [];
  for (const it of ITEMS) {
    for (const fig of [it.fig, ...(it.figs ?? []).map((f) => f.fig)].filter(Boolean)) {
      const svg = figureSVG(fig, it.name);
      if (!svg.startsWith("<svg") || /NaN|undefined|Infinity/.test(svg)) bad.push(it.id);
    }
  }
  eq(bad, []);
  eq(ITEMS.filter((it) => !it.fig).map((it) => it.id), []);
});
test("図鑑: 検索はひらがな・カタカナ・英字の大小を区別しない", () => {
  eq(normalize("だぶる ボトム"), normalize("ダブルボトム"));
  eq(searchItems("だぶるぼとむ")[0].id, "double-bottom");
  eq(searchItems("rsi")[0].id, "rsi");
  eq(searchItems("さんぞん").map((it) => it.id).includes("hs-top"), true);
  eq(searchItems("").length, ITEMS.length);
  eq(searchItems("存在しない言葉ですxyz").length, 0);
});
test("図鑑: 難易度・お気に入り・未読で絞り込める", () => {
  const fav = new Set(["vcp", "rsi"]), read = new Set(["rsi"]);
  eq(filterItems({ only: "fav" }, fav, read).map((it) => it.id).sort(), ["rsi", "vcp"]);
  eq(filterItems({ only: "fav", query: "" }, fav, read).length, 2);
  eq(filterItems({ only: "unread" }, fav, read).some((it) => it.id === "rsi"), false);
  eq(filterItems({ level: 3 }, fav, read).every((it) => it.level === 3), true);
});
test("図鑑: お気に入りと既読はブラウザ内に保存される", () => {
  store.remove("zukan:fav");
  store.remove("zukan:read");
  eq(toggleFavorite("vcp"), true);
  eq(isFavorite("vcp"), true);
  eq(toggleFavorite("vcp"), false);
  setRead("box");
  eq([isRead("box"), isRead("rsi")], [true, false]);
  setRead("box", false);
  eq(isRead("box"), false);
  eq(zukanLink("vcp").includes("#zukan/i/vcp"), true);
  eq(zukanLink("ない項目"), "");
});


// ---- 図鑑の実データ（フェーズ10B） ----
const ex = {
  code: "0000", name: "テスト", date: "2026-01-09", side: "buy", result: "bad", ret: -5.2, days: 3, entry: 100, stop: 95,
  t: ["2026-01-05", "2026-01-06", "2026-01-07", "2026-01-08", "2026-01-09", "2026-01-13", "2026-01-14", "2026-01-15"],
  o: [100, 99, 98, 97, 96, 100, 98, 96], h: [101, 100, 99, 98, 101, 101, 99, 97], l: [99, 98, 97, 95, 95.5, 99, 96, 93],
  c: [99, 98, 97, 96, 100, 99, 97, 94], v: [10, 20, 30, 40, 50, 60, 70, 80],
  zone: [1, 4], signal: 4, stop_i: 7, eval_i: 24, points: [3], hl: [{ y: 101, label: "ネックライン", tone: "neck" }],
  main: [{ vals: [null, null, 98, 98, 98, 98.5, 98, 97], tone: "b", label: "25日線" }],
  sub: { label: "RSI", range: [0, 100], levels: [{ v: 30, label: "30" }], series: [{ vals: [50, 40, 30, 20, 35, 40, 30, 20], tone: "b" }] },
};
test("図鑑の実例: 図のデータに合図・底・損切りの印、線、下段がそろう", () => {
  const fig = exampleFigure(ex);
  eq(fig.candles.length, 8);
  eq(fig.mark.map((m) => [m.i, m.t]), [[4, "buy"], [3, "dot"], [7, "stop"]]);
  eq(fig.hl.map((h) => h.tone), ["neck", "stop"]);
  eq(fig.ma[0].pts.length, 6); // null の2本は描かない
  eq(fig.sub.levels[0].y, 30);
  eq(fig.axis.left, "2026/01/05");
  eq(/NaN|undefined/.test(figureSVG(fig)), false);
});
test("図鑑の実例: クイズ用に途中で切ると、その先の印と日付を出さない", () => {
  const fig = exampleFigure(ex, { upto: 4, hideDates: true });
  eq(fig.candles.length, 5);
  eq(fig.mark.some((m) => m.t === "stop"), false);
  eq([fig.axis.left, fig.axis.prices], [undefined, false]);
});
test("図鑑の実例: 窓の端と損切りの目安が同じ値段なら1本にまとめる", () => {
  const fig = exampleFigure({ ...ex, hl: [{ y: 95, label: "窓の下端", tone: "plain" }] });
  eq(fig.hl.map((h) => h.label), ["損切りの目安（窓の下端）"]);
});
test("図鑑の実例: 結果の文章（ダマシ・うまくいった例・売りの合図・向きのない指標）", () => {
  eq(resultText(ex, 20), "3営業日後に、終値が損切りの目安（95）を下回った。買値（合図の翌日の始値）から -5.2%");
  eq(resultText({ ...ex, result: "good", ret: 4.25 }, 20), "20営業日後の終値は、買値（合図の翌日の始値）から +4.3%");
  eq(resultText({ ...ex, side: "sell", result: "good", ret: -3 }, 20), "20営業日後の終値は、合図の翌日の始値から -3.0%");
  eq(resultText({ ...ex, side: "info" }, 20), "");
});
test("図鑑: 今このサインが出ている銘柄を、直近のサイン・条件・順張りから集める", () => {
  const base = { stocks: [
    { code: "1", name: "A", recent: [{ k: "double_bottom", d: "2026-12-01" }], conds: [] },
    { code: "2", name: "B", recent: [], conds: [2], trend: {} },
    { code: "3", name: "C", recent: [], conds: [], trend: { perfect_order: true } },
  ] };
  const mom = { stocks: [{ code: "9", name: "Z", vcp: { status: "breakout", breakout_date: "2026-12-02" }, passed: true, rs: 95 }] };
  eq(currentStocks(itemById("double-bottom"), "jp", base, mom).map((s) => s.code), ["1"]);
  eq(currentStocks(itemById("ma-deviation"), "jp", base, mom).map((s) => s.code), ["2"]);
  eq(currentStocks(itemById("perfect-order"), "jp", base, mom).map((s) => s.code), ["3"]);
  eq(currentStocks(itemById("vcp"), "jp", base, mom).map((s) => [s.code, s.link]), [["9", "#jp/m/9"]]);
});
test("図鑑: バックテストの成績は比較の基準と並べ、売りの合図は「下がった割合」で出す", () => {
  const st = (win, mean) => ({ n: 100, win, mean });
  const period = { start: "2016-11-11", split: "2024-11-11", end: "2026-11-11" };
  const bt = { market: "jp", period, config: { backtest: { main_horizon: 10 } }, contrarian: { signals: {
    baseline: { train: { h: { 10: st(52, 0.5) } }, test: { h: { 10: st(54, 0.8) } } },
    double_top: { train: { h: { 10: st(40, -0.3) } }, test: { h: { 10: st(45, -0.1) } } },
  } } };
  const html = statsHTML(itemById("double-top"), bt);
  eq(html.includes("いつ買っても"), true);
  eq(html.includes("下がった割合 60%"), true);
  eq(statsHTML(itemById("rsi"), bt), "");
});


// ---- チャートパターン（フェーズ10C） ----
test("図鑑: 10Cで追加したパターンの成績は、パターン用のバックテストから出す（売りは下がった割合）", () => {
  const st = (win, mean) => ({ n: 50, win, mean });
  const pbt = { market: "us", main_horizon: 10, period: { start: "2016-11-11", split: "2024-11-11", end: "2026-11-11" }, signals: {
    baseline: { train: { h: { 10: st(52, 0.6) } }, test: { h: { 10: st(54, 0.7) } } },
    triangle_up: { train: { h: { 10: st(56, 0.1) } }, test: { h: { 10: st(58, -0.1) } } },
    triangle_down: { train: { h: { 10: st(40, -0.5) } }, test: { h: { 10: st(45, 0.9) } } },
  } };
  const html = statsHTML(itemById("triangle"), null, {}, pbt);
  eq(html.includes("三角保ち合いの上抜け") && html.includes("三角保ち合いの下抜け"), true);
  eq(html.includes("下がった割合 60%"), true);
  eq(html.includes("#us/bt"), true);
});
test("図鑑: 今出ているパターンは、毎日の判定の patterns から集める", () => {
  const base = { stocks: [{ code: "7", name: "G", recent: [], patterns: [{ k: "box_down", d: "2026-12-03" }], conds: [] }] };
  eq(currentStocks(itemById("box"), "jp", base, null).map((s) => s.code), ["7"]);
  eq(currentStocks(itemById("flag"), "jp", base, null), []);
});
test("図鑑: 追加したパターンの項目は「アプリで検出」になり、サインから図鑑へ飛べる", () => {
  for (const id of ["inverse-hs", "hs-top", "cup-handle", "triangle", "flag", "box", "golden-cross", "dead-cross"]) eq(Boolean(itemById(id).detect?.added), true);
  eq([SIGNAL_ITEM.triangle_down, SIGNAL_ITEM.golden_cross, SIGNAL_ITEM.box_up], ["triangle", "golden-cross", "box"]);
});


// ---- クイズ（フェーズ10D） ----
test("クイズ: すべての項目で問題が作れ、正解は1つで、選択肢は重ならない", () => {
  const rng = makeRng(1);
  const bad = [];
  for (const it of ITEMS) {
    for (const type of typesFor(it, false)) {
      const q = { name: questionName, side: questionSide, trap: questionTrap, summary: questionSummary }[type](it, rng);
      const ok = q.choices.length >= 2 && new Set(q.choices).size === q.choices.length && q.answer >= 0 && q.answer < q.choices.length;
      const right = type === "side" ? q.choices[q.answer] === (sideOf(it) === "buy" ? "買いの合図" : "売りの合図") : q.choices[q.answer] === it.name;
      if (!ok || !right) bad.push(`${it.id}:${type}`);
    }
  }
  eq(bad, []);
});
test("クイズ: 名前当ての図と説明の問題は、答えの名前を伏せる", () => {
  const fig = bareFigure(itemById("inverse-hs").fig);
  eq([fig.text.length, fig.hl.every((h) => !h.label), fig.mark.every((m) => !m.label)], [0, true, true]);
  eq(figureSVG(fig).includes("左肩"), false);
  eq(maskName("逆三尊は逆三尊です", itemById("inverse-hs")), "〇〇は〇〇です");
  const q = questionSummary(itemById("double-bottom"), makeRng(2));
  eq(q.prompt.includes("ダブルボトム"), false);
});
test("クイズ: 注意点の問題では、同じ注意点を持つ紛らわしい項目を選択肢に入れない", () => {
  const gc = itemById("golden-cross");
  for (let seed = 1; seed < 30; seed++) {
    const q = questionTrap(gc, makeRng(seed));
    const trap = q.prompt.split("「")[1];
    const others = q.choices.filter((c, i) => i !== q.answer).map((name) => ITEMS.find((x) => x.name === name));
    eq(others.some((x) => x.traps.some((t) => t.includes("横ばいの相場")) && trap.includes("横ばいの相場")), false);
  }
  eq(distractors(gc, 3, makeRng(3)).some((x) => gc.links.includes(x.id)), false);
});
test("クイズ: 実際のチャートの問題（形当てと、このあとどうなったか）", () => {
  const exGood = { side: "buy", result: "good" }, exBad = { side: "sell", result: "bad" };
  const a = questionAfter(itemById("double-bottom"), exGood);
  eq([a.choices[a.answer]], ["上がった（合図どおり）"]);
  const b = questionAfter(itemById("double-top"), exBad);
  eq([b.choices[b.answer]], ["上がった（損切りの目安を超えた）"]);
  const c = questionChart(itemById("double-bottom"), exGood, makeRng(4), ["double-bottom", "double-top", "inverse-hs", "gap", "doji"]);
  eq(c.choices[c.answer], "ダブルボトム");
  eq(c.choices.every((name) => ["ダブルボトム", "ダブルトップ", "逆三尊", "窓（ギャップ）", "十字線"].includes(name)), true);
});
test("クイズ: 10問の計画を作り、実例のある項目だけが実際のチャートの問題になる", () => {
  const plan = planSession({ count: 10, chartItems: ["double-bottom"], rng: makeRng(5) });
  eq(plan.length, 10);
  eq(plan.filter((p) => p.type === "chart" || p.type === "after").every((p) => p.item === "double-bottom"), true);
});
test("クイズ: 記録と苦手な項目（間違えた項目は2回続けて正解するまで残る）", () => {
  let log = [];
  log = recordAnswer(log, { item: "rsi", type: "summary", ok: false, at: "1" });
  log = recordAnswer(log, { item: "vcp", type: "name", ok: true, at: "2" });
  eq(weakItems(log).map((w) => w.id), ["rsi"]);
  log = recordAnswer(log, { item: "rsi", type: "trap", ok: true, at: "3" });
  eq(weakItems(log).map((w) => w.id), ["rsi"]); // 1回正解しただけでは残る（正答率5割）
  log = recordAnswer(log, { item: "rsi", type: "trap", ok: true, at: "4" });
  eq(weakItems(log), []);
  eq(summarizeLog(log).rate, 75);
  eq(itemStats(log).rsi.n, 3);
  const review = planSession({ count: 5, review: true, log: recordAnswer(log, { item: "macd", type: "summary", ok: false }), rng: makeRng(6) });
  eq(review.every((p) => p.item === "macd"), true);
  let many = [];
  for (let i = 0; i < LOG_MAX + 5; i++) many = recordAnswer(many, { item: "rsi", type: "summary", ok: true, at: String(i) });
  eq(many.length, LOG_MAX);
});

// 1件ずつ時間を区切って実行する（止まったままにならないように）
const limit = (ms) => new Promise((_, reject) => setTimeout(() => reject(new Error(`${ms / 1000}秒以内に終わりませんでした`)), ms));
for (const [name, fn] of asyncTests) {
  document.getElementById("out").textContent = `実行中: ${name}`;
  try { await Promise.race([fn(), limit(5000)]); results.passed++; } catch (err) { results.failed.push(`${name}: ${err?.name ?? ""} ${err?.message ?? err} ${err?.stack ?? ""}`.slice(0, 600)); }
}
db.useDatabase(db.DB_NAME);

document.getElementById("out").textContent =
  `合格 ${results.passed} 件 / 失敗 ${results.failed.length} 件\n` + results.failed.join("\n");
window.__results = results;
