// 図鑑の実例（フェーズ10B）。scripts/build_zukan_examples.py が作ったデータを、模式図と同じ描き方の図にする。
import { candleX } from "./figure.js";

// 参考例の合図の決め方（アプリの判定には使っていない）
export const REFERENCE_RULE = {
  rsi: "RSI（14日）が30を下から上に抜けた日",
  macd: "0より下で、MACD線がシグナル線を下から上に抜けた日",
  stochastics: "%D が20より下で、%K が %D を下から上に抜けた日",
  adx: "+DI が −DI を上に抜け、ADX が20以上で上向きの日",
  parabolic: "SAR の点が株価の上から下に移った日（買い側への切り替わり）",
  ichimoku: "終値が雲（先行スパン1・2の高いほう）を下から上に抜けた日",
  obv: "OBV が60日の高値を更新したのに、株価は60日の高値から5%以上下にある日",
  atr: "ATR（終値に対する割合）が、40営業日前の1.8倍以上になった日",
};

// null で途切れた値の並びを、線の区間（[x, y] の並び）に分ける
function segments(vals, n) {
  const out = [];
  let cur = [];
  for (let i = 0; i < n; i++) {
    const v = vals[i];
    if (v == null) {
      if (cur.length > 1) out.push(cur);
      cur = [];
    } else cur.push([candleX(i, n), v]);
  }
  if (cur.length > 1) out.push(cur);
  return out;
}

function subPanel(sub, n) {
  if (!sub) return null;
  const vals = [...(sub.series ?? []).flatMap((x) => x.vals.slice(0, n)), ...(sub.bars ?? []).slice(0, n), ...(sub.levels ?? []).map((l) => l.v)].filter(
    (v) => v != null,
  );
  let [lo, hi] = sub.range ?? [Math.min(...vals), Math.max(...vals)];
  if (!(hi > lo)) [lo, hi] = [lo - 1, hi + 1];
  if (!sub.range) {
    const pad = (hi - lo) * 0.08;
    [lo, hi] = [lo - pad, hi + pad];
  }
  const y = (v) => ((v - lo) / (hi - lo)) * 100;
  return {
    label: sub.label,
    levels: (sub.levels ?? []).map((l) => ({ y: y(l.v), label: l.label })),
    lines: (sub.series ?? []).flatMap((x) =>
      segments(x.vals, n).map((pts, k, all) => ({ pts: pts.map(([px, v]) => [px, y(v)]), tone: x.tone, label: k === all.length - 1 ? x.label : "" })),
    ),
    ...(sub.bars ? { bars: sub.bars.slice(0, n).map((v) => (v == null ? null : y(v))), barZero: y(0) } : {}),
  };
}

const fmtDate = (d) => d.replaceAll("-", "/");

// 実例のデータ → 図のデータ。
// upto: この本数目までで切る（クイズで「このあと」を隠すため）、hideDates: 日付と値段を出さない
export function exampleFigure(ex, { upto = null, hideDates = false, digits = 0 } = {}) {
  const n = upto == null ? ex.t.length : Math.min(ex.t.length, upto + 1);
  const candles = Array.from({ length: n }, (_, i) => [ex.o[i], ex.h[i], ex.l[i], ex.c[i]]);
  const maxV = Math.max(...ex.v.slice(0, n).map((v) => v ?? 0), 1);
  const info = ex.side === "info";
  const mark = info
    ? [{ i: ex.signal, y: ex.h[ex.signal], t: "dot", label: "この日" }]
    : [{ i: ex.signal, y: ex.side === "sell" ? ex.h[ex.signal] : ex.l[ex.signal], t: ex.side === "sell" ? "sell" : "buy", label: "合図" }];
  // 形を作る底（天井）の位置。VCP は押しの底
  const pointLabel = ex.point_label ?? (ex.side === "sell" ? "天井" : "底");
  (ex.points ?? []).forEach((p, k) => {
    const text = Array.isArray(pointLabel) ? pointLabel[k] ?? "" : pointLabel;
    if (p < n) mark.push({ i: p, y: ex.side === "sell" ? ex.h[p] : ex.l[p], t: "dot", label: text, below: ex.side !== "sell" });
  });
  if (info) {
    // 向きのない指標は、結果の印も損切りの線も描かない
  } else if (ex.stop_i != null && ex.stop_i < n) mark.push({ i: ex.stop_i, y: ex.c[ex.stop_i], t: "stop", label: "損切りの目安を超える" });
  else if (ex.result !== "bad" && ex.eval_i < n) mark.push({ i: ex.eval_i, y: ex.c[ex.eval_i], t: "dot", label: `${ex.eval_i - ex.signal}営業日後`, below: ex.side !== "sell" });
  const startX = candleX(Math.max(0, ex.zone[0]), n);
  // 損切りの目安と同じ値段の線（窓の端など）は、1本にまとめて名前を併記する
  const same = (ex.hl ?? []).find((h) => ex.stop != null && Math.abs(h.y - ex.stop) < 1e-9);
  const hl = [
    ...(ex.hl ?? []).filter((h) => h !== same).map((h) => ({ ...h, x1: startX, x2: 100 })),
    ...(ex.stop != null && !info
      ? [{ y: ex.stop, label: same ? `損切りの目安（${same.label}）` : "損切りの目安", tone: "stop", x1: startX, x2: 100, below: ex.side !== "sell" }]
      : []),
  ];
  const ma = (ex.main ?? []).flatMap((x) =>
    segments(x.vals, n).map((pts, k, all) => ({ pts, tone: x.tone, dash: x.dash, dots: x.dots, label: k === all.length - 1 ? x.label : "" })),
  );
  const clouds = [];
  if (ex.cloud) {
    const [a, b] = ex.cloud;
    let cur = [];
    for (let i = 0; i <= n; i++) {
      if (i < n && a[i] != null && b[i] != null) cur.push(i);
      else {
        if (cur.length > 1) clouds.push([cur.map((j) => [candleX(j, n), a[j]]), cur.map((j) => [candleX(j, n), b[j]])]);
        cur = [];
      }
    }
  }
  const seg = (ex.seg ?? [])
    .filter((g) => g.b[0] < n)
    .map((g) => ({ a: [candleX(g.a[0], n), g.a[1]], b: [candleX(g.b[0], n), g.b[1]], label: g.label, tone: g.tone }));
  return {
    h: 180,
    candles,
    seg,
    zone: [{ i1: Math.max(0, ex.zone[0]), i2: Math.min(n - 1, ex.zone[1]), label: "" }],
    hl,
    ma,
    clouds,
    mark: mark.filter((m) => m.i < n),
    vol: ex.v.slice(0, n).map((v) => ((v ?? 0) / maxV) * 100),
    sub: subPanel(ex.sub, n),
    axis: hideDates
      ? { prices: false }
      : { left: fmtDate(ex.t[0]), right: fmtDate(ex.t[n - 1]), format: (v) => v.toLocaleString("ja-JP", { maximumFractionDigits: digits }) },
  };
}

// 実例の結果を文章にする
export function resultText(ex, horizon) {
  if (ex.side === "info") return "";
  const sign = (v) => `${v > 0 ? "+" : ""}${v.toFixed(1)}%`;
  const base = ex.side === "sell" ? "合図の翌日の始値から" : "買値（合図の翌日の始値）から";
  if (ex.result === "bad") {
    const dir = ex.side === "sell" ? "上回った" : "下回った";
    return `${ex.days}営業日後に、終値が損切りの目安（${ex.stop.toLocaleString("ja-JP")}）を${dir}。${base} ${sign(ex.ret)}`;
  }
  return `${horizon}営業日後の終値は、${base} ${sign(ex.ret)}`;
}
