// 図鑑の模式図（SVG）を、点の座標のデータから描く。
// 画像ファイルは使わず、すべてここで描く。色は CSS の変数を使うので、ダークモードでもそのまま読める。
//
// 図のデータ（座標はすべて 0〜100。x は左→右、y は下→上）
//   line    : 値動きの折れ線 [[x, y], ...]
//   candles : ローソク足 [[始値, 高値, 安値, 終値], ...]（左から等間隔に並べる。x は自動）
//   ma      : 移動平均線などの線 [{ pts, label, tone: "a" | "b" | "c" | "band", dash }]
//   hl      : 水平線 [{ y, label, tone: "neck" | "stop" | "entry" | "pivot" | "plain", x1, x2 }]
//   seg     : 斜めの線 [{ a: [x, y], b: [x, y], label, tone }]
//   cloud   : 2本の線の間を塗る [[上の線の点], [下の線の点]]
//   zone    : 期間の色付け [{ x1, x2, label }]
//   mark    : 印 [{ x, y, t: "buy" | "sell" | "stop" | "dot", label }]（ローソク足の図では x の代わりに i = 何本目か）
//   text    : 文字だけ [{ x, y, label }]
//   vol     : 出来高の棒の高さ [0〜100, ...]（左から等間隔）。volAvg を書くと平均の線を引く
//   sub     : 下段の指標 { label, lines: [{ pts, tone, label }], levels: [{ y, label }], bars: [-100〜100, ...] }
//   h       : 上段の高さ（省略時 170）
//   axis    : 目盛り { left, right（下に出す日付）, prices（false で値段を出さない）, format（値段の書き方） }
//   yRange  : 上段の縦の範囲 [下, 上]（省略時: 線の図は 0〜100、ローソク足の図は自動）

const W = 320;
const PAD_X = 10;
const PLOT_W = W - PAD_X * 2;

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const r1 = (v) => Math.round(v * 10) / 10;

// ローソク足の図で、i 本目の中心の x（0〜100）
export const candleX = (i, n) => ((i + 0.5) / n) * 100;

function scaler(top, height, [lo, hi] = [0, 100]) {
  return {
    x: (x) => r1(PAD_X + (x / 100) * PLOT_W),
    y: (y) => r1(top + ((hi - y) / (hi - lo)) * height),
  };
}

// 上段の縦の範囲。ローソク足の図は、足の高値・安値と線に合わせて広げる（小さく描かれないように）
function yRange(fig) {
  if (fig.yRange) return fig.yRange;
  if (!fig.candles) return [0, 100];
  const ys = [
    ...fig.candles.flat(), ...(fig.hl ?? []).map((l) => l.y), ...(fig.mark ?? []).map((m) => m.y),
    ...(fig.ma ?? []).flatMap((m) => m.pts.map(([, y]) => y)),
    ...(fig.clouds ?? []).flatMap(([a, b]) => [...a, ...b].map(([, y]) => y)),
    ...(fig.seg ?? []).flatMap((g) => [g.a[1], g.b[1]]),
  ].filter((v) => Number.isFinite(v));
  const lo = Math.min(...ys), hi = Math.max(...ys);
  const pad = (hi - lo) * 0.12;
  return [lo - pad, hi + pad];
}

const path = (pts, s) => pts.map(([x, y], i) => `${i ? "L" : "M"}${s.x(x)} ${s.y(y)}`).join(" ");

// 文字はいったん集めておき、最後に重ならない位置を探して描く（線より手前に出す）
let LABELS = [];
let OBSTACLES = [];
let LINES = [];
let AREA = { top: 0, bottom: 1000 };
function label(x, y, text, cls, anchor = "start", fixed = false) {
  if (text) LABELS.push({ x, y, text: String(text), cls, anchor, fixed, ...AREA });
  return "";
}

// 文字の幅の見積もり（全角は1文字 = 文字の大きさ、半角は約0.6）
function textWidth(text, size = 10) {
  let w = 0;
  for (const ch of text) w += /[\u0000-\u00ff]/.test(ch) ? size * 0.6 : size;
  return w;
}

function boxOf(l, dy = 0) {
  const w = textWidth(l.text, l.cls.includes("zf-note") ? 10.5 : 10);
  const left = l.anchor === "end" ? l.x - w : l.anchor === "middle" ? l.x - w / 2 : l.x;
  return { l: left - 1, r: left + w + 1, t: l.y + dy - 10, b: l.y + dy + 2 };
}
const overlaps = (a, b) => a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b;

// 線（折れ線・ローソク足）を細かい点の集まりとして、文字を避ける対象に加える
function addLineObstacles(pts) {
  for (let k = 1; k < pts.length; k++) {
    const [x1, y1] = pts[k - 1], [x2, y2] = pts[k];
    const steps = Math.max(1, Math.ceil(Math.hypot(x2 - x1, y2 - y1) / 4));
    for (let j = 0; j <= steps; j++) {
      const x = x1 + ((x2 - x1) * j) / steps, y = y1 + ((y2 - y1) * j) / steps;
      LINES.push({ l: x - 1.5, r: x + 1.5, t: y - 1.5, b: y + 1.5 });
    }
  }
}

// 文字ごとに、元の位置の近くで「他の文字・印と重ならず、線にもなるべくかからない」位置を探す
function placeLabels() {
  const placed = [...OBSTACLES, ...LABELS.filter((l) => l.fixed).map((l) => boxOf(l))];
  const out = [];
  const DY = [0, -11, 11, -22, 22, -33, 33, -44, 44];
  const DX = [0, -24, 24, -48, 48];
  for (const l of LABELS) {
    if (l.fixed) {
      out.push(`<text x="${l.x}" y="${l.y}" class="zf-t ${l.cls}" text-anchor="${l.anchor}">${esc(l.text)}</text>`);
      continue;
    }
    let best = null;
    for (const dx of DX) {
      for (const dy of DY) {
        const b = boxOf({ ...l, x: l.x + dx }, dy);
        if (b.t < l.top || b.b > l.bottom || b.l < 2 || b.r > W - 2) continue;
        const hitText = placed.filter((p) => overlaps(p, b)).length;
        const hitLine = LINES.filter((p) => overlaps(p, b)).length;
        // 文字どうしの重なりを最も避け、次に線、最後に元の位置からの距離
        const score = hitText * 1000 + hitLine * 10 + Math.abs(dy) / 11 + Math.abs(dx) / 12;
        if (!best || score < best.score) best = { score, dx, dy, b };
      }
    }
    best ??= { dx: 0, dy: 0, b: boxOf(l, 0) };
    placed.push(best.b);
    out.push(`<text x="${r1(l.x + best.dx)}" y="${r1(l.y + best.dy)}" class="zf-t ${l.cls}" text-anchor="${l.anchor}">${esc(l.text)}</text>`);
  }
  return out.join("");
}

// 文字が図の端からはみ出さないように、寄せる向きを決める
const anchorFor = (px) => (px > W - 60 ? "end" : px < 60 ? "start" : "middle");

function drawMain(fig, s, top, height) {
  AREA = { top: top - 12, bottom: top + height + 6 };
  const out = [];
  const n = fig.candles?.length ?? 0;
  const xOf = (m) => (m.i != null && n ? candleX(m.i, n) : m.x);

  const half = n ? 50 / n : 0;
  for (const z of fig.zone ?? []) {
    // ローソク足の図では i1〜i2 本目を囲む
    const x1 = s.x(z.i1 != null ? candleX(z.i1, n) - half : z.x1), x2 = s.x(z.i2 != null ? candleX(z.i2, n) + half : z.x2);
    out.push(`<rect x="${x1}" y="${top}" width="${r1(x2 - x1)}" height="${height}" class="zf-zone"/>`);
    out.push(label(r1((x1 + x2) / 2), top + 11, z.label, "zf-zone-t", "middle"));
  }
  // 雲（2本の線の間を塗る）: cloud = [上の線の点, 下の線の点]
  for (const [a, b] of [...(fig.cloud ? [fig.cloud] : []), ...(fig.clouds ?? [])]) {
    const pts = [...a, ...[...b].reverse()].map(([x, y]) => `${s.x(x)},${s.y(y)}`).join(" ");
    out.push(`<polygon points="${pts}" class="zf-cloud"/>`);
  }
  for (const l of fig.hl ?? []) {
    const y = s.y(l.y), x1 = s.x(l.x1 ?? 0), x2 = s.x(l.x2 ?? 100);
    out.push(`<line x1="${x1}" y1="${y}" x2="${x2}" y2="${y}" class="zf-hl zf-${l.tone ?? "plain"}"/>`);
    addLineObstacles([[x1, y], [x2, y]]);
    const above = l.below ? y + 11 : y - 3;
    out.push(label(l.lx != null ? s.x(l.lx) : x2, above, l.label, `zf-${l.tone ?? "plain"}-t`, l.lx != null ? "middle" : "end"));
  }
  for (const m of fig.ma ?? []) {
    if (m.dots) out.push(m.pts.map(([x, y]) => `<circle cx="${s.x(x)}" cy="${s.y(y)}" r="1.4" class="zf-sar zf-ma-${m.tone ?? "a"}-t"/>`).join(""));
    else out.push(`<path d="${path(m.pts, s)}" class="zf-ma zf-ma-${m.tone ?? "a"}${m.dash ? " zf-dash" : ""}"/>`);
    addLineObstacles(m.pts.map(([x, y]) => [s.x(x), s.y(y)]));
    if (m.label) {
      const [lx, ly] = m.pts[m.pts.length - 1];
      out.push(label(s.x(lx), s.y(ly) - 4, m.label, `zf-ma-${m.tone ?? "a"}-t`, "end"));
    }
  }
  if (fig.line) {
    out.push(`<path d="${path(fig.line, s)}" class="zf-line"/>`);
    addLineObstacles(fig.line.map(([x, y]) => [s.x(x), s.y(y)]));
  }
  if (n) {
    const step = PLOT_W / n;
    const bw = Math.max(3, Math.min(14, step * 0.55));
    fig.candles.forEach(([o, h, l, c], i) => {
      const cx = s.x(candleX(i, n));
      const up = c >= o;
      const yTop = s.y(Math.max(o, c)), yBot = s.y(Math.min(o, c));
      out.push(`<line x1="${cx}" y1="${s.y(h)}" x2="${cx}" y2="${s.y(l)}" class="zf-wick ${up ? "zf-up" : "zf-down"}"/>`);
      OBSTACLES.push({ l: cx - bw / 2, r: cx + bw / 2, t: s.y(h), b: s.y(l) });
      out.push(
        `<rect x="${r1(cx - bw / 2)}" y="${yTop}" width="${r1(bw)}" height="${r1(Math.max(1.2, yBot - yTop))}" class="zf-body ${up ? "zf-up" : "zf-down"}"/>`,
      );
    });
  }
  for (const g of fig.seg ?? []) {
    const [ax, ay] = g.a, [bx, by] = g.b;
    out.push(`<line x1="${s.x(ax)}" y1="${s.y(ay)}" x2="${s.x(bx)}" y2="${s.y(by)}" class="zf-seg zf-${g.tone ?? "plain"}"/>`);
    addLineObstacles([[s.x(ax), s.y(ay)], [s.x(bx), s.y(by)]]);
    if (g.label) {
      const px = s.x(g.lx ?? bx), py = s.y(g.ly ?? by) - 4;
      out.push(label(px, py, g.label, `zf-${g.tone ?? "plain"}-t`, anchorFor(px)));
    }
  }
  for (const m of fig.mark ?? []) {
    // ローソク足の印は、足と重ならないよう 買い＝安値の下 / 売り＝高値の上 に置く
    const bar = m.i != null && n ? fig.candles[m.i] : null;
    const my = bar && m.t === "buy" ? Math.min(m.y, bar[2]) : bar && m.t === "sell" ? Math.max(m.y, bar[1]) : m.y;
    const px = s.x(xOf(m)), py = s.y(my);
    if (m.t === "buy") {
      out.push(`<path d="M${px} ${py + 3} l-5 8 h10 z" class="zf-buy"/>`);
      OBSTACLES.push({ l: px - 6, r: px + 6, t: py + 2, b: py + 12 });
      out.push(label(px, py + 22, m.label, "zf-buy-t", anchorFor(px)));
    } else if (m.t === "sell") {
      out.push(`<path d="M${px} ${py - 3} l-5 -8 h10 z" class="zf-sell"/>`);
      OBSTACLES.push({ l: px - 6, r: px + 6, t: py - 12, b: py - 2 });
      out.push(label(px, py - 14, m.label, "zf-sell-t", anchorFor(px)));
    } else if (m.t === "stop") {
      out.push(`<path d="M${px - 4} ${py - 4} l8 8 M${px + 4} ${py - 4} l-8 8" class="zf-x"/>`);
      out.push(label(px, py + 15, m.label, "zf-stop-t", anchorFor(px)));
    } else {
      out.push(`<circle cx="${px}" cy="${py}" r="3" class="zf-dot"/>`);
      OBSTACLES.push({ l: px - 4, r: px + 4, t: py - 4, b: py + 4 });
      out.push(label(px, m.below ? py + 14 : py - 6, m.label, "zf-dot-t", anchorFor(px)));
    }
  }
  for (const t of fig.text ?? []) {
    const px = s.x(t.x);
    out.push(label(px, s.y(t.y), t.label, "zf-note", t.anchor ?? anchorFor(px), true));
  }
  return out.join("");
}

function drawVolume(vol, top, height, avg = null) {
  AREA = { top, bottom: top + height };
  const avgLine = () => {
    if (avg == null) return "";
    const y = r1(top + height - (avg / 100) * (height - 12));
    return `<line x1="${PAD_X}" y1="${y}" x2="${W - PAD_X}" y2="${y}" class="zf-hl zf-pivot"/>` + label(W - PAD_X, y - 2, "平均", "zf-pivot-t", "end");
  };
  const step = PLOT_W / vol.length;
  const bw = Math.max(2, step * 0.6);
  const bars = vol.map((v, i) => {
    const h = r1((Math.max(0, v) / 100) * (height - 12));
    const x = r1(PAD_X + step * (i + 0.5) - bw / 2);
    return `<rect x="${x}" y="${r1(top + height - h)}" width="${r1(bw)}" height="${h}" class="zf-vol"/>`;
  });
  return bars.join("") + avgLine() + label(PAD_X, top + 9, "出来高", "zf-sub-t");
}

function drawSub(sub, top, height) {
  AREA = { top, bottom: top + height };
  // 凡例がある場合は、題名の下にもう1行とり、線はその下から描く（目盛りの数字と重ならないように）
  const hasLegend = (sub.lines ?? []).some((l) => l.label);
  const head = hasLegend ? 26 : 14;
  const s = scaler(top + head, height - head - 4);
  const out = [`<line x1="${PAD_X}" y1="${top}" x2="${W - PAD_X}" y2="${top}" class="zf-sep"/>`];
  if (sub.bars) {
    const step = PLOT_W / sub.bars.length;
    const zero = s.y(sub.barZero ?? 50);
    sub.bars.forEach((v, i) => {
      if (v == null) return;
      const y = sub.barZero != null ? s.y(v) : s.y(50 + v / 2);
      const x = r1(PAD_X + step * (i + 0.5) - step * 0.3);
      out.push(`<rect x="${x}" y="${Math.min(y, zero)}" width="${r1(step * 0.6)}" height="${r1(Math.abs(zero - y))}" class="zf-vol"/>`);
    });
  }
  for (const l of sub.levels ?? []) {
    const y = s.y(l.y);
    out.push(`<line x1="${PAD_X}" y1="${y}" x2="${W - PAD_X}" y2="${y}" class="zf-hl zf-plain"/>`);
    out.push(label(W - PAD_X, y - 2, l.label, "zf-sub-t", "end"));
  }
  for (const l of sub.lines ?? []) {
    out.push(`<path d="${path(l.pts, s)}" class="zf-ma zf-ma-${l.tone ?? "a"}${l.dash ? " zf-dash" : ""}"/>`);
    addLineObstacles(l.pts.map(([x, y]) => [s.x(x), s.y(y)]));
  }
  for (const m of sub.mark ?? []) {
    out.push(`<circle cx="${s.x(m.x)}" cy="${s.y(m.y)}" r="3" class="zf-dot"/>`);
    if (m.label) out.push(label(s.x(m.x), s.y(m.y) + (m.below ? 13 : -6), m.label, "zf-dot-t", anchorFor(s.x(m.x))));
  }
  out.push(label(PAD_X, top + 11, sub.label, "zf-sub-t"));
  const legend = (sub.lines ?? []).filter((l) => l.label).map((l) => `<tspan class="zf-ma-${l.tone ?? "a"}-t">${esc(l.label)}</tspan>`);
  if (legend.length) out.push(`<text x="${PAD_X}" y="${top + 23}" class="zf-t">${legend.join("　")}</text>`);
  return out.join("");
}

// 図のデータから SVG の文字列を作る。title は読み上げ用の説明
export function figureSVG(fig, title = "") {
  LABELS = [];
  OBSTACLES = [];
  LINES = [];
  const mainH = fig.h ?? 170;
  const top = 14;
  let y = top + mainH + 8;
  const parts = [drawMain(fig, scaler(top, mainH, yRange(fig)), top, mainH)];
  if (fig.vol) {
    parts.push(drawVolume(fig.vol, y, 46, fig.volAvg));
    y += 50;
  }
  if (fig.sub) {
    parts.push(drawSub(fig.sub, y, 110));
    y += 114;
  }
  if (fig.axis) {
    const a = fig.axis;
    const range = yRange(fig);
    const hi = fig.candles ? Math.max(...fig.candles.map((c) => c[1])) : range[1];
    const lo = fig.candles ? Math.min(...fig.candles.map((c) => c[2])) : range[0];
    const fmt = a.format ?? ((v) => String(Math.round(v)));
    const sc = scaler(top, mainH, range);
    if (a.prices !== false) {
      // 値段の数字は固定位置に置き、ほかの文字がこれを避ける
      const at = LABELS.length;
      label(W - PAD_X, sc.y(hi) + 9, fmt(hi), "zf-sub-t", "end", true);
      label(W - PAD_X, sc.y(lo) - 2, fmt(lo), "zf-sub-t", "end", true);
      LABELS.unshift(...LABELS.splice(at, 2));
    }
    if (a.left || a.right) {
      AREA = { top: y, bottom: y + 14 };
      parts.push(`<text x="${PAD_X}" y="${y + 10}" class="zf-t zf-sub-t">${esc(a.left ?? "")}</text>`);
      parts.push(`<text x="${W - PAD_X}" y="${y + 10}" class="zf-t zf-sub-t" text-anchor="end">${esc(a.right ?? "")}</text>`);
      y += 14;
    }
  }
  const height = y;
  parts.push(placeLabels());
  return `<svg class="zfig" viewBox="0 0 ${W} ${height}" role="img" aria-label="${esc(title)}" xmlns="http://www.w3.org/2000/svg">${parts.join("")}</svg>`;
}

// 図に描いてある印の凡例（その図で使っている種類だけ）
export function figureLegend(fig) {
  const has = (t) => (fig.mark ?? []).some((m) => m.t === t);
  const tones = new Set([...(fig.hl ?? []), ...(fig.seg ?? [])].map((l) => l.tone ?? "plain"));
  const items = [];
  if (has("buy")) items.push(`<span><i class="zl-buy"></i>買いの合図</span>`);
  if (has("sell")) items.push(`<span><i class="zl-sell"></i>売りの合図</span>`);
  if (has("stop") || tones.has("stop")) items.push(`<span><i class="zl-stop"></i>損切りの目安</span>`);
  // 緑の実線は「ネックライン」と書いた図だけ凡例に出す（抵抗線などは図の中に名前を書いている）
  const neckNamed = [...(fig.hl ?? []), ...(fig.seg ?? [])].some((l) => l.tone === "neck" && /ネックライン/.test(l.label ?? ""));
  if (neckNamed) items.push(`<span><i class="zl-neck"></i>ネックライン</span>`);
  if (tones.has("pivot")) items.push(`<span><i class="zl-pivot"></i>ピボット（上抜けの基準）</span>`);
  return items.length ? `<div class="zf-legend small">${items.join("")}</div>` : "";
}
