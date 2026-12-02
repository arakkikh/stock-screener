// 「手法」の画面（フェーズ9A）。手法の追加・編集・削除・並べ替え。保存先はブラウザ内の IndexedDB だけ。
import { esc } from "./format.js";
import { EARNINGS, hasRules, ruleSummary, activeMethods, loadMethods, saveMethod, deleteMethod, moveMethod, newMethodId } from "./methods.js";

const FIELDS = [
  ["entry", "エントリー条件", "例: 25日線を割ってから反発したとき"],
  ["take", "利確ルール", "例: 25日線まで戻したら半分売る"],
  ["stop", "損切りルール", "例: 買値から−5%、または直近安値割れ"],
  ["holding", "想定の保有期間", "例: 1〜2週間"],
];

function formHTML(m) {
  const r = m.rules;
  return `<form class="form" data-method-form="${esc(m.id)}">
    <label>手法の名前</label><input type="text" name="name" maxlength="40" value="${esc(m.name)}" required>
    ${m.linked ? `<p class="small muted">この手法は、アプリの既存ルール（${m.linked === "choruko" ? "逆張りの条件1〜4" : "順張りのブレイクアウト"}）と連動します。下の項目は、自分用のメモとして書き換えられます。</p>` : ""}
    ${FIELDS.map(([key, label, ph]) => `<label>${label}（任意）</label><textarea name="${key}" rows="2" placeholder="${esc(ph)}">${esc(r[key] || "")}</textarea>`).join("")}
    <label>決算をまたぐか</label>
    <select name="earnings">${Object.entries(EARNINGS).map(([k, v]) => `<option value="${k}" ${r.earnings === k ? "selected" : ""}>${v}</option>`).join("")}</select>
    <label>守りたいルールのチェックリスト（任意・1行に1つ）</label>
    <textarea name="checklist" rows="4" placeholder="例: 決算前に手仕舞う&#10;1回の損失は資金の1%まで">${esc((r.checklist || []).join("\n"))}</textarea>
    <p class="small muted">ルールを1つも登録しない手法は、ルール違反の判定をせず、日記と成績の集計だけ行います。</p>
    <div data-method-errors></div>
    <div class="actions"><button type="submit" class="primary">保存</button></div>
  </form>`;
}

function itemHTML(m, count, first, last) {
  return `<details class="closed method" data-method="${esc(m.id)}">
    <summary><span>${esc(m.name)}${m.linked ? ` <span class="badge tag">アプリのルールと連動</span>` : hasRules(m) ? "" : ` <span class="badge tag">ルール未設定</span>`}</span>
      <span class="small muted">${count}件</span></summary>
    <p class="small muted">${esc(ruleSummary(m))}</p>
    ${formHTML(m)}
    <div class="actions">
      <button type="button" data-mt="up" ${first ? "disabled" : ""}>↑ 上へ</button>
      <button type="button" data-mt="down" ${last ? "disabled" : ""}>↓ 下へ</button>
      <button type="button" data-mt="delete">削除</button>
    </div>
  </details>`;
}

export function methodsHTML(methods, positions) {
  const list = activeMethods(methods);
  const counts = {};
  for (const p of positions) if (p.methodId) counts[p.methodId] = (counts[p.methodId] || 0) + 1;
  const blank = { id: "new", name: "", linked: null, rules: { entry: "", take: "", stop: "", holding: "", earnings: "", checklist: [] } };
  return `<section class="card">
      <h2>手法</h2>
      <p class="small muted">取引ごとに、どの手法で買ったかを選びます。手法は自由に追加・編集・削除できます。件数はその手法で登録した取引の数です。</p>
      ${list.length ? list.map((m, i) => itemHTML(m, counts[m.id] || 0, i === 0, i === list.length - 1)).join("") : `<p class="small muted">手法がありません。下から追加してください。</p>`}
    </section>
    <section class="card">
      <h2>手法を追加</h2>
      ${formHTML(blank)}
    </section>
    <section class="card small muted">手法とルールは、この端末のこのブラウザの中にだけ保存されます。削除した手法も、過去の取引の集計では名前が残ります。</section>`;
}

function readForm(form, base) {
  const v = (name) => form.elements[name].value;
  return {
    ...base,
    name: v("name"),
    rules: {
      entry: v("entry").trim(), take: v("take").trim(), stop: v("stop").trim(), holding: v("holding").trim(),
      earnings: v("earnings"),
      checklist: v("checklist").split("\n").map((x) => x.trim()).filter(Boolean),
    },
  };
}

export function initMethods(app, rerender) {
  app.addEventListener("submit", async (event) => {
    const form = event.target.closest("[data-method-form]");
    if (!form) return;
    event.preventDefault();
    const id = form.dataset.methodForm;
    const all = await loadMethods();
    const base = id === "new" ? { id: newMethodId(), linked: null, order: all.length, deleted: false } : all.find((m) => m.id === id);
    try {
      await saveMethod(readForm(form, base), all);
      rerender();
    } catch (err) {
      form.querySelector("[data-method-errors]").innerHTML = `<div class="alert danger">${esc(err.message).replace(/\n/g, "<br>")}</div>`;
    }
  });
  app.addEventListener("click", async (event) => {
    const el = event.target.closest("[data-mt]");
    if (!el) return;
    const id = el.closest("[data-method]").dataset.method;
    if (el.dataset.mt === "delete") {
      if (!confirm("この手法を削除します。過去の取引の記録と集計には名前が残ります。よろしいですか？")) return;
      await deleteMethod(id);
    } else {
      await moveMethod(id, el.dataset.mt === "up" ? -1 : 1);
    }
    rerender();
  });
}
