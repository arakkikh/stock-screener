// 図鑑のクイズ（フェーズ10D）の画面。問題づくりと記録の計算は zukan/quiz.js。
// 正誤の記録は、この端末のブラウザの中にだけ保存する。
import { store } from "./store.js";
import { esc } from "./format.js";
import { itemById } from "./zukan/items.js";
import { figureSVG, figureLegend } from "./zukan/figure.js";
import { exampleFigure, resultText } from "./zukan/examples.js";
import {
  QUIZ_KEY, TYPES, makeRng, planSession, recordAnswer, summarizeLog, weakItems,
  questionName, questionSide, questionTrap, questionSummary, questionChart, questionAfter,
} from "./zukan/quiz.js";

const MARKET_NAME = { jp: "日本株", us: "米国株" };
const COUNT = 10;
let session = null; // { questions, index, answers, review, market }

const loadLog = () => {
  const log = store.get(QUIZ_KEY, []);
  return Array.isArray(log) ? log : [];
};
const quizMarket = () => (store.get("zukan:market", store.get("market", "jp")) === "us" ? "us" : "jp");

async function getJSON(path) {
  try {
    const res = await fetch(path, { cache: "no-cache" });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

// ------------------------------------------------------------ 出題の準備

async function buildQuestions(review, market) {
  const index = await getJSON(`data/zukan/${market}/_index.json`);
  const chartItems = Object.entries(index?.items ?? {})
    .filter(([id, x]) => x.examples > 0 && x.key !== "atr" && itemById(id))
    .map(([id]) => id);
  const rng = makeRng();
  const plan = planSession({ count: COUNT, review, log: loadLog(), chartItems, rng });
  const questions = [];
  for (const p of plan) {
    const item = itemById(p.item);
    if (p.type === "chart" || p.type === "after") {
      const data = await getJSON(`data/zukan/${market}/${item.id}.json`);
      const list = [...(data?.good ?? []), ...(data?.bad ?? [])].filter((ex) => ex.side !== "info");
      if (!list.length) {
        questions.push(questionSummary(item, rng));
        continue;
      }
      const ex = list[Math.floor(rng() * list.length)];
      questions.push(p.type === "chart" ? questionChart(item, ex, rng, chartItems) : questionAfter(item, ex));
    } else {
      const make = { name: questionName, side: questionSide, trap: questionTrap, summary: questionSummary }[p.type];
      questions.push(make(item, rng));
    }
  }
  return questions;
}

// ------------------------------------------------------------ 表示

function statsHTML(log) {
  const s = summarizeLog(log);
  if (!s.n) return `<p class="small muted">まだ記録はありません。</p>`;
  const types = Object.entries(s.byType)
    .map(([t, x]) => `<li>${esc(TYPES[t] ?? t)}: ${Math.round((x.ok / x.n) * 100)}%（${x.ok} / ${x.n}問）</li>`)
    .join("");
  return `<p>これまでの正答率 <b class="num">${s.rate}%</b>（${s.ok} / ${s.n}問）</p><ul class="zk-ul small">${types}</ul>`;
}

function weakHTML(log) {
  const weak = weakItems(log).slice(0, 8);
  if (!weak.length) return `<p class="small muted">苦手な項目はありません（間違えた項目は、2回続けて正解するまでここに出ます）。</p>`;
  return `<div class="zk-chipset">${weak
    .map((w) => `<a class="zk-chip" href="#zukan/i/${w.id}">${esc(itemById(w.id)?.name ?? w.id)}<span class="small muted">　${w.rate}%</span></a>`)
    .join("")}</div>`;
}

export function renderQuizHome(app) {
  const log = loadLog();
  const market = quizMarket();
  const weak = weakItems(log);
  app.innerHTML = `
  <a class="back" href="#zukan">← 図鑑の一覧</a>
  <section class="card">
    <h2>図鑑のクイズ</h2>
    <p class="small">図鑑の内容から${COUNT}問出します。形の名前当て、買い・売りの判断、注意点の見分けのほか、アプリの過去データの実際のチャートから「この形は何か」「このあとどうなったか」も出します（実際のチャートは、答えるまで銘柄名・日付・値段を隠します）。</p>
    <div class="chips">${["jp", "us"].map((m) => `<button type="button" class="${m === market ? "on" : ""}" data-qz-market="${m}">実際のチャートは${MARKET_NAME[m]}</button>`).join("")}</div>
    <div class="actions">
      <button type="button" data-qz-start="normal">${COUNT}問はじめる</button>
      <button type="button" data-qz-start="review" ${weak.length ? "" : "disabled"}>苦手を復習する（${weak.length}項目）</button>
    </div>
  </section>
  <section class="card">
    <h2>記録</h2>
    ${statsHTML(log)}
    <h3>苦手な項目</h3>
    ${weakHTML(log)}
    <p class="small muted">記録はこの端末のブラウザの中にだけ保存されます。</p>
    ${log.length ? `<p class="small"><button type="button" data-qz-reset>記録を消す</button></p>` : ""}
  </section>`;
  window.scrollTo(0, 0);
}

// 「この形は？」の問題: 売買の向きの印だけ残し、文字は消す
const bareChart = (fig) => ({ ...fig, mark: fig.mark.filter((m) => m.t === "buy" || m.t === "sell").map((m) => ({ ...m, label: "" })) });

function questionFigure(q, answered) {
  if (q.ex) {
    // 答える前は、合図の日までを、名前・日付・値段・線を隠して描く
    const fig = answered
      ? exampleFigure(q.ex)
      : q.type === "chart"
        ? bareChart(exampleFigure({ ...q.ex, hl: [], seg: [], points: [], main: [], sub: null, cloud: null, stop: null }, { upto: q.ex.signal, hideDates: true }))
        : exampleFigure(q.ex, { upto: q.ex.signal, hideDates: true });
    return `<figure class="zk-fig">${figureSVG(fig, "クイズのチャート")}${answered ? figureLegend(fig) : ""}</figure>`;
  }
  return q.fig ? `<figure class="zk-fig">${figureSVG(q.fig, "クイズの模式図")}</figure>` : "";
}

function renderQuestion(app) {
  const s = session;
  const q = s.questions[s.index];
  const chosen = s.answers[s.index];
  const answered = chosen != null;
  const item = itemById(q.item);
  const choices = q.choices
    .map((c, i) => {
      const cls = !answered ? "" : i === q.answer ? "ok" : i === chosen ? "ng" : "";
      return `<button type="button" class="qz-choice ${cls}" data-qz-choice="${i}" ${answered ? "disabled" : ""}>${esc(c)}</button>`;
    })
    .join("");
  const reveal = !answered
    ? ""
    : `<div class="alert ${chosen === q.answer ? "entry" : "danger"}"><b>${chosen === q.answer ? "正解" : "不正解"}</b>
        <small>正解は「${esc(q.choices[q.answer])}」。${esc(q.explain ?? "")}</small></div>
      ${q.ex ? `<p class="small"><b>${esc(q.ex.name)}</b>（${esc(q.ex.code)}）　合図 ${q.ex.date.replaceAll("-", "/")}　${esc(item.name)}<br>${esc(resultText(q.ex, 20))}</p>` : ""}
      <p class="small"><a href="#zukan/i/${item.id}">図鑑で「${esc(item.name)}」を読む</a></p>
      <div class="actions"><button type="button" data-qz-next>${s.index + 1 < s.questions.length ? "次の問題へ" : "結果を見る"}</button></div>`;
  app.innerHTML = `
  <a class="back" href="#zukan/quiz">← クイズのはじめに戻る</a>
  <section class="card qz">
    <p class="small muted">${s.review ? "苦手の復習" : "クイズ"}　${s.index + 1} / ${s.questions.length}　・　${esc(TYPES[q.type])}</p>
    <p class="qz-prompt">${esc(q.prompt).replace(/\n/g, "<br>")}</p>
    ${questionFigure(q, answered)}
    <div class="qz-choices">${choices}</div>
    ${reveal}
  </section>`;
}

function renderResult(app) {
  const s = session;
  const ok = s.questions.filter((q, i) => s.answers[i] === q.answer).length;
  const wrong = s.questions.filter((q, i) => s.answers[i] !== q.answer).map((q) => itemById(q.item));
  const unique = [...new Map(wrong.map((x) => [x.id, x])).values()];
  app.innerHTML = `
  <a class="back" href="#zukan">← 図鑑の一覧</a>
  <section class="card">
    <h2>結果: ${ok} / ${s.questions.length}問 正解</h2>
    ${unique.length ? `<h3>間違えた項目（図鑑で読み直す）</h3><div class="zk-chipset">${unique.map((x) => `<a class="zk-chip" href="#zukan/i/${x.id}">${esc(x.name)}</a>`).join("")}</div>` : `<p>全問正解です。</p>`}
    <div class="actions">
      <button type="button" data-qz-start="normal">もう一度（${COUNT}問）</button>
      <button type="button" data-qz-start="review" ${weakItems(loadLog()).length ? "" : "disabled"}>苦手を復習する</button>
    </div>
    <p class="small"><a href="#zukan/quiz">記録を見る</a></p>
  </section>`;
  window.scrollTo(0, 0);
}

// 途中の問題があれば続きを、なければはじめの画面を出す
export function renderQuiz(app) {
  if (!session) return renderQuizHome(app);
  if (session.index >= session.questions.length) return renderResult(app);
  return renderQuestion(app);
}

export function initQuiz(app, route) {
  app.addEventListener("click", async (event) => {
    const t = event.target.closest("[data-qz-start],[data-qz-choice],[data-qz-next],[data-qz-market],[data-qz-reset],.back");
    if (!t) return;
    if (t.classList.contains("back")) {
      if (t.getAttribute("href") === "#zukan/quiz" && session && session.index < session.questions.length) session = null; // 途中でやめる
      return;
    }
    if (t.dataset.qzMarket) {
      store.set("zukan:market", t.dataset.qzMarket);
      renderQuizHome(app);
    } else if (t.dataset.qzReset !== undefined) {
      if (confirm("クイズの記録をすべて消します。よろしいですか？")) {
        store.remove(QUIZ_KEY);
        renderQuizHome(app);
      }
    } else if (t.dataset.qzStart) {
      const review = t.dataset.qzStart === "review";
      t.disabled = true;
      t.textContent = "問題を用意しています…";
      const market = quizMarket();
      const questions = await buildQuestions(review, market);
      session = { questions, index: 0, answers: [], review, market };
      if (location.hash !== "#zukan/quiz") location.hash = "#zukan/quiz";
      else route();
    } else if (t.dataset.qzChoice !== undefined && session) {
      const q = session.questions[session.index];
      const choice = Number(t.dataset.qzChoice);
      session.answers[session.index] = choice;
      store.set(QUIZ_KEY, recordAnswer(loadLog(), { item: q.item, type: q.type, ok: choice === q.answer }));
      renderQuestion(app);
    } else if (t.dataset.qzNext !== undefined && session) {
      session.index++;
      renderQuiz(app);
      window.scrollTo(0, 0);
    }
  });
}

// テスト用: 出題中の状態を消す
export function resetQuizSession() {
  session = null;
}
