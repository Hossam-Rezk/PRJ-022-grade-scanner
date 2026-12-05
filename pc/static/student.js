// PRJ-022 - student quiz: answer an exam online, get the marks and the correct answers
const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const num = (n) => String(Math.round(n * 100) / 100);
const LETTERS = "ABCDEF";
const app = $("#app");
const VERDICT = { supports: ["Correct", "v-supports"], contradicts: ["Contradicts the answer", "v-contradicts"],
                  neither: ["Not covered", "v-neither"], blank: ["Not answered", "v-blank"],
                  correct: ["Correct", "v-correct"], wrong: ["Wrong", "v-wrong"], partial: ["Partly correct", "v-partial"] };
const badge = (v) => `<span class="badge ${(VERDICT[v] || ["", "v-blank"])[1]}">${esc((VERDICT[v] || [v])[0])}</span>`;

function toast(text) {
  const t = $("#toast");
  t.textContent = text;
  t.className = "bad";
  t.hidden = false;
  setTimeout(() => { t.hidden = true; }, 5000);
}

async function api(path, json) {
  const r = await fetch("/api" + path, json === undefined ? {} : {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(json) });
  if (!r.ok) {
    let detail = r.statusText;
    try { detail = (await r.json()).detail || detail; } catch (e) { /* not JSON */ }
    throw new Error(detail);
  }
  return r.json();
}

async function chooseExam() {
  const exams = await api("/quiz");
  app.innerHTML = `<div class="card"><h2>Choose your quiz</h2><div class="list">
    ${exams.map((e) => `<a class="item" href="?exam=${encodeURIComponent(e.id)}"><span>${esc(e.title)}
      <small>${e.questions} question(s)</small></span></a>`).join("") || '<div class="empty">No quizzes yet.</div>'}
  </div></div>`;
}

async function showExam(id) {
  const exam = await api("/quiz/" + encodeURIComponent(id));
  $("#title").textContent = exam.title;
  document.title = exam.title;
  app.innerHTML = `
  <div class="card q"><h2>${esc(exam.title)}</h2>
    <p class="hint">${esc(exam.subject)} &middot; ${exam.questions.length} questions &middot; ${num(exam.out_of)} marks.
      Answer every question, then press Submit to see your marks and the correct answers.</p>
    <label>Your name<input id="name" autocomplete="name" placeholder="First and last name"></label>
  </div>
  ${exam.questions.map((q, i) => `
  <div class="card q" data-q="${esc(q.id)}">
    <h3>${i + 1}. ${esc(q.text)} <small>(${num(q.marks)} mark${q.marks === 1 ? "" : "s"})</small></h3>
    ${q.type === "mcq"
      ? q.options.map((o, k) => `<label class="opt"><input type="radio" name="${esc(q.id)}" value="${k}">
          <b>${LETTERS[k]}</b> ${esc(o)}</label>`).join("")
      : `<textarea rows="3" placeholder="Write your answer in full sentences."></textarea>`}
  </div>`).join("")}
  <div class="row" style="justify-content:flex-end"><button id="submit" class="btn primary">Submit answers</button></div>`;

  $("#submit").addEventListener("click", async (e) => {
    const name = $("#name").value.trim();
    if (!name) { $("#name").focus(); return toast("Please write your name first."); }
    const answers = {};
    let empty = 0;
    for (const q of exam.questions) {
      const box = app.querySelector(`[data-q="${CSS.escape(q.id)}"]`);
      if (q.type === "mcq") {
        const picked = box.querySelector("input:checked");
        answers[q.id] = picked ? +picked.value : null;
        if (!picked) empty += 1;
      } else {
        answers[q.id] = box.querySelector("textarea").value;
        if (!answers[q.id].trim()) empty += 1;
      }
    }
    if (empty && !confirm(`${empty} question(s) have no answer. Submit anyway?`)) return;
    e.target.disabled = true;
    e.target.textContent = "Marking your answers...";
    try {
      showResult(await api(`/quiz/${encodeURIComponent(exam.id)}/submit`, { name, answers }));
    } catch (err) {
      toast(err.message);
      e.target.disabled = false;
      e.target.textContent = "Submit answers";
    }
  });
}

function showResult(r) {
  const pct = r.out_of ? Math.round(100 * r.total / r.out_of) : 0;
  app.innerHTML = `
  <div class="card score q"><div class="hint">${esc(r.name)}, your score:</div>
    <div class="big">${num(r.total)} / ${num(r.out_of)}</div><div class="hint">${pct}%</div></div>
  ${r.questions.map((q, i) => `
  <div class="card q">
    <div class="answer-head"><h3>${i + 1}. ${esc(q.text)}</h3>
      <span class="row" style="flex-wrap:nowrap">${badge(q.verdict)} <b>${num(q.marks)} / ${num(q.out_of)}</b></span></div>
    ${q.type === "mcq" ? `<div class="choices">${q.options.map((o, k) => `
      <div class="choice ${k === q.correct_choice ? "right" : ""} ${k === q.your_choice ? "picked" : ""}">
        <b>${LETTERS[k]}</b> ${esc(o)}<small>${k === q.correct_choice ? "correct answer" : ""}${
          k === q.your_choice ? (k === q.correct_choice ? " &middot; your answer" : "your answer") : ""}</small></div>`).join("")}
      </div>` : `
      <div class="hint">Your answer</div>
      <div class="yours">${q.your_answer ? esc(q.your_answer) : "<i>No answer</i>"}</div>
      <div class="hint">Model answer</div>
      ${q.model_answer.map((p) => `<div class="kp2"><span>${esc(p.text)}</span>
        <span class="row" style="flex-wrap:nowrap">${badge(p.verdict)} <small>${num(p.marks)} mark${p.marks === 1 ? "" : "s"}</small></span></div>`).join("")}`}
  </div>`).join("")}
  <p class="hint">Written answers are marked automatically; your teacher may still check them.</p>`;
  window.scrollTo({ top: 0 });
}

const id = new URLSearchParams(location.search).get("exam");
(id ? showExam(id) : chooseExam()).catch((e) => {
  app.innerHTML = `<div class="card empty">${esc(e.message)}</div>`;
});
