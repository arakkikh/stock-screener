// アドバイス（フェーズ9C）。自分の過去の記録から「行動のクセ」「手法ごとの得意・苦手」「ルールの守り方」を集計する。
// 個別銘柄の売買は勧めない。必ず根拠の数字（件数・勝率・損益）を一緒に返す。
// 計算だけで画面に依存しない（tests/js でテストする）。判定の基準は config/thresholds.yaml の diary（仮置き）。
import { tradeOf, summarize } from "./stats.js";
import { targetOf } from "./diary.js";

// config にまだ diary がないとき（データの更新前）に使う値。config/thresholds.yaml と同じにしておく
export const DIARY_DEFAULTS = {
  advice: {
    min_trades: 5,
    reliable_trades: 10,
    win_rate_gap_pct: 15,
    hold_ratio: 1.3,
    early_take_ratio: 0.5,
    losing_streak: 2,
    size_up_ratio: 1.3,
    busy_week_trades: 3,
    max_patterns: 3,
    caution_min_trades: 5,
  },
  ai_sites: [
    { name: "Claude", url: "https://claude.ai/new" },
    { name: "ChatGPT", url: "https://chatgpt.com/" },
    { name: "Gemini", url: "https://gemini.google.com/app" },
    { name: "Grok", url: "https://grok.com/" },
  ],
};

export function diaryConfig(cfg) {
  const d = cfg?.diary ?? {};
  const sites = (d.ai_sites ?? []).filter((s) => s?.name && /^https:\/\//.test(s.url || ""));
  return { advice: { ...DIARY_DEFAULTS.advice, ...(d.advice ?? {}) }, ai_sites: sites.length ? sites : DIARY_DEFAULTS.ai_sites };
}

export const DISCLAIMER = "過去の自分の記録を集計したもので、投資助言ではありません。個別銘柄の売買を勧めるものでもありません。";
export const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];
const HOLD_BUCKETS = [[5, "5日以内"], [20, "6〜20日"], [60, "21〜60日"], [Infinity, "61日以上"]];

// ------------------------------------------------------------ 表示用の小さな部品（文字だけ）

export const yenText = (v) => (v == null ? "—" : `${v < 0 ? "−" : v > 0 ? "+" : ""}${Math.abs(Math.round(v)).toLocaleString("ja-JP")}円`);
const signedPct = (v) => (v == null ? "—" : `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toFixed(1)}%`);
const pctText = (v) => (v == null ? "—" : `${Math.round(v)}%`);
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const mean = (list) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : null);

// ------------------------------------------------------------ 材料

// 決済済みの取引に、日記（気分・自信度・環境・振り返り）を合わせる
//   journals … 取引の日記（IndexedDB の trades）、usdjpy … 円換算のレート
export function adviceTrades(positions, journals, usdjpy) {
  const byId = new Map(journals.map((j) => [j.id, j]));
  return positions
    .filter((p) => p.sell)
    .map((p) => {
      const t = tradeOf(p, usdjpy);
      const j = byId.get(p.id) ?? {};
      const fx = p.market === "us" ? usdjpy : 1;
      const target = targetOf(p);
      return {
        ...t,
        mood: j.mood ?? null,
        confidence: j.confidence ?? null,
        regime: j.env?.regime?.key ?? null,
        regimeLabel: j.env?.regime?.label ?? null,
        asPlanned: j.review?.asPlanned ?? null,
        target,
        beforeTarget: target ? p.sell.price < target : null,
        invest: fx > 0 ? p.buyPrice * p.qty * fx : null,
        weekday: new Date(`${p.buyDate}T00:00:00Z`).getUTCDay(),
      };
    })
    .sort((a, b) => cmp(a.pos.sell.date, b.pos.sell.date) || cmp(a.pos.buyDate, b.pos.buyDate));
}

const winOf = (list) => (list.length ? (list.filter((t) => t.pnl > 0).length / list.length) * 100 : null);
const pnlOf = (list) => list.reduce((a, t) => a + (t.pnlJpy ?? 0), 0);
// 「勝率◯%（◯件、損益◯円）」
export const evidence = (list) => `勝率${pctText(winOf(list))}（${list.length}件、損益${yenText(pnlOf(list))}）`;

function groups(list, keyOf) {
  const map = new Map();
  for (const t of list) {
    const key = keyOf(t);
    if (key == null) continue;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(t);
  }
  return map;
}

// 連敗の直後に買った取引か（買った日より前に決済した取引が、直前に何連敗していたか）
export function streakBefore(trades, t) {
  const before = trades.filter((x) => x !== t && x.pos.sell.date < t.pos.buyDate).sort((a, b) => cmp(a.pos.sell.date, b.pos.sell.date));
  let run = 0;
  for (let i = before.length - 1; i >= 0 && before[i].pnl < 0; i--) run++;
  return run;
}

// その週の月曜日（YYYY-MM-DD）
export function weekStart(iso) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

// ------------------------------------------------------------ パターン

// 目立つパターンを探す。返す形: { key, title, fact, next, n, few, score, tone }
//   tone … "good"（得意）／"bad"（苦手・クセ）／"info"
//   nameOf … 手法の id から名前を返す関数
//   skips … 見送った銘柄（{ closeAtNote, now }）の一覧（見送りの精度に使う）
//   money … false にすると、金額（円）の代わりに損益率で書く（AIへの書き出しで実額を出さないとき）
export function findPatterns(trades, { cfg = DIARY_DEFAULTS.advice, nameOf = (id) => id, skips = [], money = true } = {}) {
  const c = { ...DIARY_DEFAULTS.advice, ...cfg };
  const amount = (list) => (money ? `損益${yenText(pnlOf(list))}` : `平均損益率${signedPct(mean(list.map((t) => t.ret)))}`);
  const ev = (list) => `勝率${pctText(winOf(list))}（${list.length}件、${amount(list)}）`;
  const out = [];
  const add = (p) => out.push({ few: p.n < c.reliable_trades, ...p });
  const enough = (list) => list.length >= c.min_trades;
  // ある切り口の勝率が、比べる相手と gap 以上違うもの
  const compare = (key, list, base, baseLabel, title, nextGood, nextBad) => {
    if (!enough(list) || base == null) return;
    const w = winOf(list);
    const gap = w - base;
    if (Math.abs(gap) < c.win_rate_gap_pct) return;
    add({
      key, n: list.length, score: Math.abs(gap), tone: gap > 0 ? "good" : "bad",
      title: title(gap > 0),
      fact: `${ev(list)}。${baseLabel}は勝率${pctText(base)}です。`,
      next: gap > 0 ? nextGood : nextBad,
    });
  };

  // 手法別の得意・苦手（「手法なし」も同じように見る）
  const byMethod = groups(trades, (t) => t.methodId ?? "none");
  for (const [id, list] of byMethod) {
    const others = trades.filter((t) => (t.methodId ?? "none") !== id);
    const name = nameOf(id);
    compare(`method:${id}`, list, others.length ? winOf(others) : null, "ほかの手法",
      (good) => (id === "none" ? `「手法なし」の取引は${good ? "成績が良い" : "成績が悪い"}` : `${good ? "得意" : "苦手"}な手法: ${name}`),
      id === "none" ? "その場の判断で何を見ていたかを日記に書き、手法として登録する" : `「${name}」の条件に合うときに取引を絞る`,
      id === "none" ? "手法を決めてから買う。決まらなければ見送る" : `「${name}」はロットを小さくするか、ルールを見直す`);
  }

  // 手法と相場環境の相性
  for (const [id, list] of byMethod) {
    const base = winOf(list);
    for (const [regime, sub] of groups(list, (t) => t.regime)) {
      if (sub.length === list.length) continue;
      const label = sub[0].regimeLabel ?? regime;
      compare(`regime:${id}:${regime}`, sub, base, "この手法の全体",
        (good) => `${nameOf(id)}は相場環境「${label}」のとき${good ? "相性が良い" : "相性が悪い"}`,
        `相場環境が「${label}」のときに「${nameOf(id)}」を使う`,
        `相場環境が「${label}」のときは「${nameOf(id)}」を見送るか小さく試す`);
    }
  }

  // 手法のすり替え
  const switched = trades.filter((t) => t.switched);
  const kept = trades.filter((t) => !t.switched);
  if (enough(switched) && kept.length) {
    const gap = winOf(switched) - winOf(kept);
    if (gap <= -c.win_rate_gap_pct || pnlOf(switched) < 0) {
      add({
        key: "switch", n: switched.length, score: Math.max(Math.abs(gap), 10), tone: "bad",
        title: "途中で手法（考え方）を変えた取引",
        fact: `変えた取引は${ev(switched)}。変えなかった取引は${ev(kept)}。`,
        next: "買ったときの手法の出口で売る。考えを変えるなら、先に「手法を変える」で記録する",
      });
    }
  }

  // 損切りの遅れ: 負けトレードの平均保有日数が、勝ちトレードより長い
  const wins = trades.filter((t) => t.pnl > 0), losses = trades.filter((t) => t.pnl < 0);
  if (enough(trades) && wins.length >= 2 && losses.length >= 2) {
    const dw = mean(wins.map((t) => t.days)), dl = mean(losses.map((t) => t.days));
    if (dw > 0 ? dl / dw >= c.hold_ratio : dl > 0) {
      add({
        key: "late-stop", n: trades.length, score: dw > 0 ? Math.min(40, (dl / dw - 1) * 30) : 20, tone: "bad",
        title: "負けトレードを長く持っている（損切りの遅れ）",
        fact: `負けトレードの平均保有日数は${Math.round(dl)}日（${losses.length}件、${amount(losses)}）、勝ちトレードは${Math.round(dw)}日（${wins.length}件）。`,
        next: "損切りの条件に届いたら、その日のうちに売る",
      });
    }
  }

  // 利益を伸ばせていない: 利確目標の手前で売ることが多い
  const withTarget = wins.filter((t) => t.target);
  if (enough(withTarget)) {
    const early = withTarget.filter((t) => t.beforeTarget);
    const share = early.length / withTarget.length;
    if (share >= c.early_take_ratio) {
      add({
        key: "early-take", n: withTarget.length, score: share * 30, tone: "bad",
        title: "利確目標の手前で売ることが多い",
        fact: `利確目標を決めていた勝ちトレード${withTarget.length}件のうち${early.length}件（${pctText(share * 100)}）を目標の手前で売りました。このときの${amount(withTarget)}です。`,
        next: "目標の手前で売りたくなったら、理由を日記に書いてから決める",
      });
    }
  }

  // 連敗の直後の取引（成績とロット）
  const after = trades.filter((t) => streakBefore(trades, t) >= c.losing_streak);
  const usual = trades.filter((t) => !after.includes(t));
  if (enough(after) && usual.length) {
    const gap = winOf(after) - winOf(usual);
    const ia = mean(after.filter((t) => t.invest != null).map((t) => t.invest)), iu = mean(usual.filter((t) => t.invest != null).map((t) => t.invest));
    const sizeUp = ia != null && iu > 0 && ia / iu >= c.size_up_ratio;
    if (gap <= -c.win_rate_gap_pct || sizeUp) {
      add({
        key: "after-streak", n: after.length, score: Math.max(Math.abs(gap), sizeUp ? 20 : 0), tone: "bad",
        title: `${c.losing_streak}連敗以上の直後の取引`,
        fact: `連敗の直後は${ev(after)}、それ以外は${ev(usual)}。${sizeUp ? `買い金額の平均はふだんの${(ia / iu).toFixed(1)}倍です。` : ""}`,
        next: "連敗したら、次の1回はロットを半分にするか1日あける",
      });
    }
  }

  // 気分・自信度との関係
  for (const [mood, list] of groups(trades, (t) => t.mood)) {
    const others = trades.filter((t) => t.mood && t.mood !== mood);
    compare(`mood:${mood}`, list, others.length ? winOf(others) : null, "ほかの気分のとき",
      (good) => `気分「${mood}」で買ったときは${good ? "成績が良い" : "成績が悪い"}`,
      `「${mood}」のときの判断の仕方を日記で確かめ、基準にする`,
      `「${mood}」を選んだ日は、登録の前に一度見送る`);
  }
  const conf = (t) => (t.confidence == null ? null : t.confidence >= 4 ? "high" : t.confidence <= 2 ? "low" : null);
  for (const [level, list] of groups(trades, conf)) {
    const others = trades.filter((t) => t.confidence != null && conf(t) !== level);
    const label = level === "high" ? "自信度4〜5" : "自信度1〜2";
    compare(`confidence:${level}`, list, others.length ? winOf(others) : null, "それ以外の自信度のとき",
      (good) => `${label}のときは${good ? "成績が良い" : "成績が悪い"}`,
      level === "high" ? "自信度が高いときの根拠を、ほかの取引でも確かめる" : "自信が低いときの何が良かったのかを日記で見直す",
      level === "high" ? "自信度が高いときほど、損切り価格を先に決めてから買う" : "自信度が2以下なら見送る");
  }

  // ルール違反のコスト（手法ごと）
  const violated = trades.filter((t) => t.violated && !t.noRules);
  if (enough(trades) && violated.length) {
    const parts = [...groups(violated, (t) => t.methodId ?? "none")].map(([id, list]) => `${nameOf(id)} ${list.length}件・${amount(list)}`);
    const cost = pnlOf(violated);
    add({
      key: "violation-cost", n: violated.length, score: cost < 0 ? 25 : 5, tone: cost < 0 ? "bad" : "info",
      title: "ルール違反のあった取引の損益",
      fact: `違反のあった取引は${violated.length}件（${parts.join("、")}）。違反のない取引は${ev(trades.filter((t) => !violated.includes(t)))}。`,
      next: cost < 0 ? "いちばん多い違反を1つ選び、次の取引ではそれだけ守る" : "違反しても結果が良かった取引は、ルールを見直す材料として日記に残す",
    });
  }

  // 曜日・保有期間・取引の頻度の偏り
  for (const [day, list] of groups(trades, (t) => t.weekday)) {
    const others = trades.filter((t) => t.weekday !== day);
    compare(`weekday:${day}`, list, others.length ? winOf(others) : null, "ほかの曜日",
      (good) => `${WEEKDAYS[day]}曜日に買った取引は${good ? "成績が良い" : "成績が悪い"}`,
      `${WEEKDAYS[day]}曜日に何を見て買ったかを日記で確かめる`,
      `${WEEKDAYS[day]}曜日の買いは、前日に決めた銘柄だけにする`);
  }
  const bucket = (t) => HOLD_BUCKETS.find(([max]) => t.days <= max)[1];
  for (const [label, list] of groups(trades, bucket)) {
    const others = trades.filter((t) => bucket(t) !== label);
    compare(`hold:${label}`, list, others.length ? winOf(others) : null, "ほかの保有期間",
      (good) => `保有${label}の取引は${good ? "成績が良い" : "成績が悪い"}`,
      `想定の保有期間を「${label}」に合わせて計画する`,
      `保有が${label}になる取引は、想定の保有期間を超えたら見直す`);
  }
  const perWeek = groups(trades, (t) => weekStart(t.pos.buyDate));
  const busy = trades.filter((t) => perWeek.get(weekStart(t.pos.buyDate)).length >= c.busy_week_trades);
  const calm = trades.filter((t) => !busy.includes(t));
  if (calm.length) compare("busy-week", busy, winOf(calm), "それ以外の取引",
    (good) => `同じ週に${c.busy_week_trades}件以上買った取引は${good ? "成績が良い" : "成績が悪い"}`,
    "取引が多い週に何が起きていたかを日記で確かめる",
    `1週間に買うのは${c.busy_week_trades - 1}件までにする`);

  // 見送りの精度（見送った銘柄が、その後に下がったか）
  const judged = skips.filter((s) => s.closeAtNote > 0 && s.now > 0);
  if (judged.length >= c.min_trades) {
    const moves = judged.map((s) => (s.now / s.closeAtNote - 1) * 100);
    const down = moves.filter((m) => m < 0).length;
    const share = (down / judged.length) * 100;
    add({
      key: "skip", n: judged.length, score: Math.abs(share - 50) / 2, tone: share >= 50 ? "good" : "info",
      title: "見送りの精度",
      fact: `見送った銘柄${judged.length}件のうち、その後に下がったのは${down}件（${pctText(share)}）。平均の値動きは${mean(moves).toFixed(1)}%。`,
      next: share >= 50 ? "見送った理由を書き続け、効いている理由を手法のルールにする" : "見送った後に上がった銘柄の理由を見直す",
    });
  }

  // 参考値でないものを先に、目立つ順に
  return out.sort((a, b) => Number(a.few) - Number(b.few) || b.score - a.score);
}

// ------------------------------------------------------------ 手法別の成績

export function methodRows(trades, nameOf = (id) => id, minTrades = DIARY_DEFAULTS.advice.reliable_trades) {
  return [...groups(trades, (t) => t.methodId ?? "none")]
    .map(([id, list]) => ({ id, name: nameOf(id), ...summarize(list, minTrades), pnlJpy: pnlOf(list) }))
    .sort((a, b) => b.n - a.n || cmp(a.name, b.name));
}

// ------------------------------------------------------------ 週・月のふりかえり

// period … "week" / "month"、anchor … その週の日付か "YYYY-MM"
export function periodRange(period, anchor) {
  if (period === "month") {
    const [y, m] = anchor.slice(0, 7).split("-").map(Number);
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return { from: `${anchor.slice(0, 7)}-01`, to: `${anchor.slice(0, 7)}-${String(last).padStart(2, "0")}`, label: `${y}年${m}月` };
  }
  const from = weekStart(anchor);
  const end = new Date(`${from}T00:00:00Z`);
  end.setUTCDate(end.getUTCDate() + 6);
  const to = end.toISOString().slice(0, 10);
  return { from, to, label: `${Number(from.slice(5, 7))}/${Number(from.slice(8))}〜${Number(to.slice(5, 7))}/${Number(to.slice(8))}の週` };
}

export function shiftPeriod(period, anchor, step) {
  if (period === "month") {
    const [y, m] = anchor.slice(0, 7).split("-").map(Number);
    const d = new Date(Date.UTC(y, m - 1 + step, 1));
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
  }
  const d = new Date(`${weekStart(anchor)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 7 * step);
  return d.toISOString().slice(0, 10);
}

// ふりかえり。期間中に決済した取引の手法別の成績、守れたルール、目立つパターン（3つまで）、次に意識すること（1つ）
//   allTrades … adviceTrades の結果（全期間）。パターンは期間の終わりまでの全記録で探す（件数を確保するため）
//   dailies … 日々の日記、journals … 取引の日記
export function periodReview(allTrades, { from, to }, { cfg = DIARY_DEFAULTS.advice, nameOf = (id) => id, dailies = [], journals = [], skips = [] } = {}) {
  const c = { ...DIARY_DEFAULTS.advice, ...cfg };
  const inPeriod = allTrades.filter((t) => t.pos.sell.date >= from && t.pos.sell.date <= to);
  const bought = allTrades.filter((t) => t.pos.buyDate >= from && t.pos.buyDate <= to).length;
  // 守れたルール（決済のときのチェックリスト）と違反
  const rules = new Map();
  for (const t of inPeriod) {
    if (t.noRules) continue;
    for (const ch of t.pos.sell.checks ?? []) {
      const r = rules.get(ch.text) ?? { text: ch.text, kept: 0, total: 0 };
      r.total++;
      if (ch.kept) r.kept++;
      rules.set(ch.text, r);
    }
  }
  const days = dailies.filter((d) => d.id >= from && d.id <= to);
  const ruleDays = { kept: days.filter((d) => d.ruleKept === "yes").length, broken: days.filter((d) => d.ruleKept === "no").length };
  const upTo = allTrades.filter((t) => t.pos.sell.date <= to);
  const patterns = findPatterns(upTo, { cfg: c, nameOf, skips }).slice(0, c.max_patterns);
  // 次に意識すること: いちばん目立つ「クセ」の次の一手。なければ期間中の振り返りの「次に活かすこと」
  const habit = patterns.find((p) => p.tone === "bad");
  const ids = new Set(inPeriod.map((t) => t.pos.id));
  const written = journals.filter((j) => ids.has(j.id) && j.review?.next).map((j) => j.review.next);
  const next = habit ? habit.next : written.length ? written[written.length - 1] : patterns[0]?.next ?? null;
  return {
    trades: inPeriod,
    bought,
    methods: methodRows(inPeriod, nameOf, c.reliable_trades),
    total: { n: inPeriod.length, win: winOf(inPeriod), pnlJpy: pnlOf(inPeriod), violated: inPeriod.filter((t) => t.violated && !t.noRules).length },
    rules: [...rules.values()].sort((a, b) => a.kept / a.total - b.kept / b.total || b.total - a.total),
    ruleDays,
    dailies: days.length,
    patterns,
    next,
    nextFrom: habit ? "pattern" : written.length ? "review" : patterns.length ? "pattern" : null,
  };
}

// ------------------------------------------------------------ 買う登録のときの注意（1行）

// 選んだ手法・気分に当てはまるクセがあれば1行で返す。件数が足りなければ null
export function entryCaution(trades, { methodId = null, mood = null, confidence = null } = {}, { cfg = DIARY_DEFAULTS.advice, nameOf = (id) => id } = {}) {
  const c = { ...DIARY_DEFAULTS.advice, ...cfg };
  const overall = winOf(trades);
  const lines = [];
  const check = (list, text) => {
    if (list.length < c.caution_min_trades) return;
    const w = winOf(list);
    lines.push({ gap: w - overall, text: `${text}の勝率は${pctText(w)}（${list.length}件、損益${yenText(pnlOf(list))}）です。${list.length < c.reliable_trades ? "参考値です。" : ""}` });
  };
  if (mood) check(trades.filter((t) => t.mood === mood), `「${mood}」を選んだとき`);
  if (confidence != null) {
    const high = confidence >= 4, low = confidence <= 2;
    if (high || low) check(trades.filter((t) => t.confidence != null && (high ? t.confidence >= 4 : t.confidence <= 2)), high ? "自信度4〜5のとき" : "自信度1〜2のとき");
  }
  // 気分・自信度は、全体より目立って悪いときだけ出す
  const notable = lines.filter((l) => l.gap <= -c.win_rate_gap_pct).sort((a, b) => a.gap - b.gap);
  if (notable.length) return notable[0].text;
  if (methodId) {
    const list = trades.filter((t) => (t.methodId ?? "none") === methodId);
    if (list.length >= c.caution_min_trades) {
      const w = winOf(list);
      return `「${nameOf(methodId)}」のときの勝率は${pctText(w)}（${list.length}件、損益${yenText(pnlOf(list))}）です。${list.length < c.reliable_trades ? "参考値です。" : ""}`;
    }
  }
  return null;
}
