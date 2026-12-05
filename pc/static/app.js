// PRJ-022 Grade Scanner - teacher website (no build step, no libraries)
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const num = (n) => String(Math.round(n * 100) / 100);
const LETTERS = "ABCDEF";

const state = { tab: "exams", exams: [], exam: null, batches: [], batchId: null,
                results: null, etag: null, studentId: null, status: null };
const LABEL = { supports: "Supports", contradicts: "Contradicts", neither: "Neither",
                partial: "Partly supports", blank: "Blank", correct: "Correct", wrong: "Wrong",
                several: "Several filled" };
const isMcq = (q) => q.type === "mcq";
const qMarks = (q) => isMcq(q) ? +q.marks || 0 : q.points.reduce((a, p) => a + (+p.marks || 0), 0);

async function api(path, options = {}) {
  if (options.json !== undefined) {
    options.method = options.method || "POST";
    options.headers = { "Content-Type": "application/json" };
    options.body = JSON.stringify(options.json);
  }
  const r = await fetch("/api" + path, options);
  if (!r.ok) {
    let detail = r.statusText;
    try { detail = (await r.json()).detail || detail; } catch (e) { /* not JSON */ }
    throw new Error(detail);
  }
  return r.json();
}

let toastTimer;
function toast(text, bad = false) {
  const t = $("#toast");
  t.textContent = text;
  t.className = bad ? "bad" : "";
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, bad ? 6000 : 2500);
}
const fail = (e) => toast(e.message || String(e), true);

// ------------------------------------------------------------------ tabs
function showTab(name) {
  state.tab = name;
  $$("#tabs button").forEach((b) => b.classList.toggle("active", b.dataset.tab === name));
  $$(".tab").forEach((s) => { s.hidden = s.id !== "tab-" + name; });
  if (name === "scan") fillExamSelect();
  if (name === "review" || name === "results") loadBatches().catch(fail);
}
$("#tabs").addEventListener("click", (e) => {
  if (e.target.dataset.tab) showTab(e.target.dataset.tab);
});

// ------------------------------------------------------------------ exams
async function loadExams() {
  state.exams = await api("/exams");
  const list = $("#exam-list");
  list.innerHTML = state.exams.length ? state.exams.map((x) => `
    <button class="item ${state.exam && state.exam.id === x.id ? "active" : ""}" data-id="${esc(x.id)}">
      <span>${esc(x.title)}<small>${x.questions} question(s), ${num(x.marks)} marks</small></span>
    </button>`).join("") : '<div class="empty">No exams yet.</div>';
  fillExamSelect();
}

function fillExamSelect() {
  const sel = $("#scan-exam");
  const keep = sel.value;
  sel.innerHTML = state.exams.map((x) => `<option value="${esc(x.id)}">${esc(x.title)}</option>`).join("");
  if (keep) sel.value = keep;
}

const blankQuestion = (type = "written") => type === "mcq"
  ? { type: "mcq", text: "", options: ["", "", "", ""], answer: 0, marks: 1 }
  : { type: "written", text: "", lines: 4, points: [{ text: "", marks: 1 }] };

function questionEditor(q, i) {
  const typeSwitch = `<span class="seg">
      <button data-act="type-written" class="${isMcq(q) ? "" : "on"}">Written answer</button>
      <button data-act="type-mcq" class="${isMcq(q) ? "on" : ""}">Multiple choice</button></span>`;
  const head = `<div class="question-head"><h3>Question ${i + 1}</h3>
      <span class="row">${typeSwitch}<button class="btn small danger" data-act="del-q">Remove</button></span></div>`;
  if (isMcq(q)) {
    return `<div class="question" data-q="${i}">${head}
      <div class="qmeta">
        <label>Question<textarea data-f="text" rows="2">${esc(q.text)}</textarea></label>
        <label>Marks<input data-f="marks" type="number" min="0.5" step="0.5" value="${esc(q.marks)}"></label>
      </div>
      <label style="margin-bottom:4px">Options: tick the correct answer</label>
      ${q.options.map((o, k) => `
      <div class="option" data-o="${k}">
        <input type="radio" name="answer-${i}" data-f="answer" ${q.answer === k ? "checked" : ""} title="Correct answer">
        <span class="letter">${LETTERS[k]}</span>
        <input type="text" data-f="otext" value="${esc(o)}" placeholder="Option ${LETTERS[k]}">
        <button class="btn small" data-act="del-o" ${q.options.length <= 2 ? "disabled" : ""}>Remove</button>
      </div>`).join("")}
      ${q.options.length < 6 ? '<button class="btn small" data-act="add-o">+ Add option</button>' : ""}
    </div>`;
  }
  return `<div class="question" data-q="${i}">${head}
    <div class="qmeta">
      <label>Question<textarea data-f="text" rows="2">${esc(q.text)}</textarea></label>
      <label>Answer lines on the sheet<input data-f="lines" type="number" min="1" max="12" value="${esc(q.lines)}"></label>
    </div>
    <label style="margin-bottom:4px">Model answer: one key point per row, with its marks</label>
    ${q.points.map((p, k) => `
    <div class="point" data-p="${k}">
      <input data-f="ptext" value="${esc(p.text)}" placeholder="A full sentence, e.g. Water enters the cell by osmosis.">
      <input data-f="pmarks" type="number" min="0.5" step="0.5" value="${esc(p.marks)}" title="Marks">
      <button class="btn small" data-act="del-p" title="Remove key point">Remove</button>
    </div>`).join("")}
    <button class="btn small" data-act="add-p">+ Add key point</button>
  </div>`;
}

function renderEditor() {
  const x = state.exam;
  const box = $("#exam-editor");
  if (!x) {
    box.innerHTML = '<div class="card empty">Choose an exam on the left, or create a new one.</div>';
    return;
  }
  const total = x.questions.reduce((s, q) => s + qMarks(q), 0);
  box.innerHTML = `
  <div class="card stack">
    <div class="qmeta">
      <label>Exam title<input id="x-title" value="${esc(x.title)}" placeholder="e.g. Cells and Enzymes Quiz"></label>
      <label>Subject<input id="x-subject" value="${esc(x.subject || "Biology")}"></label>
    </div>
    ${x.questions.map(questionEditor).join("")}
    <div class="row">
      <button class="btn" data-act="add-q">+ Add written question</button>
      <button class="btn" data-act="add-mcq">+ Add multiple-choice question</button>
    </div>
    <hr>
    <div class="row">
      <button class="btn primary" data-act="save">Save exam</button>
      ${x.id ? `<a class="btn" target="_blank" href="/api/exams/${esc(x.id)}/sheet.pdf">Print answer sheet (PDF)</a>
      <a class="btn" target="_blank" href="student.html?exam=${esc(x.id)}">Open as student quiz</a>
      <button class="btn danger" data-act="delete">Delete exam</button>` : ""}
      <span class="hint">Total: ${num(total)} marks</span>
    </div>
    <p class="hint">Write each key point as one complete sentence: the classifier compares the student's
      answer with it. Multiple-choice answers are read from the filled bubble. Print the answer sheet
      again after any change, because the sheet layout changes with the questions.</p>
  </div>`;
}

function readEditor() {
  const x = state.exam;
  x.title = $("#x-title").value;
  x.subject = $("#x-subject").value;
  $$("#exam-editor .question").forEach((el) => {
    const q = x.questions[+el.dataset.q];
    q.text = $('[data-f="text"]', el).value;
    if (isMcq(q)) {
      q.marks = +$('[data-f="marks"]', el).value || 0;
      $$(".option", el).forEach((oe) => {
        const k = +oe.dataset.o;
        q.options[k] = $('[data-f="otext"]', oe).value;
        if ($('[data-f="answer"]', oe).checked) q.answer = k;
      });
    } else {
      q.lines = +$('[data-f="lines"]', el).value || 4;
      $$(".point", el).forEach((pe) => {
        const p = q.points[+pe.dataset.p];
        p.text = $('[data-f="ptext"]', pe).value;
        p.marks = +$('[data-f="pmarks"]', pe).value || 0;
      });
    }
  });
}

$("#exam-list").addEventListener("click", async (e) => {
  const item = e.target.closest(".item");
  if (!item) return;
  try {
    state.exam = await api("/exams/" + item.dataset.id);
    renderEditor();
    loadExams();
  } catch (err) { fail(err); }
});

$("#exam-new").addEventListener("click", () => {
  state.exam = { title: "", subject: "Biology", questions: [blankQuestion()] };
  renderEditor();
  loadExams();
});

$("#exam-editor").addEventListener("click", async (e) => {
  const act = e.target.dataset.act;
  if (!act) return;
  readEditor();
  const x = state.exam;
  const qEl = e.target.closest(".question");
  const qi = qEl ? +qEl.dataset.q : -1;
  const q = qEl ? x.questions[qi] : null;
  try {
    if (act === "add-q") x.questions.push(blankQuestion());
    if (act === "add-mcq") x.questions.push(blankQuestion("mcq"));
    if (act === "del-q") x.questions.splice(qi, 1);
    if (act === "type-mcq" && !isMcq(q)) x.questions[qi] = { ...blankQuestion("mcq"), text: q.text };
    if (act === "type-written" && isMcq(q)) x.questions[qi] = { ...blankQuestion(), text: q.text };
    if (act === "add-p") q.points.push({ text: "", marks: 1 });
    if (act === "del-p") q.points.splice(+e.target.closest(".point").dataset.p, 1);
    if (act === "add-o" && q.options.length < 6) q.options.push("");
    if (act === "del-o") {
      const k = +e.target.closest(".option").dataset.o;
      q.options.splice(k, 1);
      if (q.answer === k) q.answer = 0; else if (q.answer > k) q.answer -= 1;
    }
    if (act === "save") {
      state.exam = await api("/exams", { json: x });
      toast("Exam saved.");
      await loadExams();
    }
    if (act === "delete") {
      if (!confirm('Delete the exam "' + x.title + '"? Batches already scanned keep their marks.')) return;
      await api("/exams/" + x.id, { method: "DELETE" });
      state.exam = null;
      await loadExams();
    }
    renderEditor();
  } catch (err) { fail(err); }
});

// ------------------------------------------------------------------ scan
$("#scan-start").addEventListener("click", async () => {
  const exam_id = $("#scan-exam").value;
  if (!exam_id) return toast("Create an exam first.", true);
  try {
    const r = await api("/scan/start", { json: { exam_id, name: $("#scan-name").value,
      simulate: $("#scan-source").value === "sim" } });
    state.batchId = r.batch;
    state.studentId = null;
    poll();
  } catch (err) { fail(err); }
});
$("#scan-stop").addEventListener("click", () => api("/scan/stop", { json: {} }).then(poll, fail));
$("#scan-resume").addEventListener("click", () => api("/scan/resume", { json: {} }).then(poll, fail));

$("#upload-go").addEventListener("click", async () => {
  const files = $("#upload-files").files;
  const exam_id = $("#scan-exam").value;
  if (!exam_id) return toast("Create an exam first.", true);
  if (!files.length) return toast("Choose one or more photos first.", true);
  const form = new FormData();
  form.append("exam_id", exam_id);
  form.append("name", $("#scan-name").value);
  for (const f of files) form.append("files", f);
  try {
    const r = await api("/batches/upload", { method: "POST", body: form });
    state.batchId = r.batch;
    state.studentId = null;
    $("#upload-files").value = "";
    toast("Photos received. Marking has started.");
    poll();
  } catch (err) { fail(err); }
});

async function hardwareCheck(kind, button) {
  const out = $("#check-result");
  button.disabled = true;
  out.innerHTML = `<p class="check hint">${kind === "pico" ? "Talking to the Pico..." : "Turning the camera on..."}</p>`;
  try {
    const r = await api("/hardware/" + kind, { json: {} });
    out.innerHTML = kind === "pico"
      ? `<div class="check"><span class="ok">Pico answers on ${esc(r.port)}</span><br>
           ${esc(r.version)}<br>${esc(r.status)}<br>${esc(r.sensors)} <span class="hint">(1 = sensor sees paper)</span></div>`
      : `<div class="check"><span class="${r.blurry ? "no" : "ok"}">Camera on: ${r.width} x ${r.height},
           sharpness ${r.sharpness}${r.blurry ? " (blurry or dark: check focus, light and the lens)" : ""}</span>
           <span class="hint">, ${r.seconds} s to start</span><img src="${r.image}" alt="Camera picture"></div>`;
  } catch (err) {
    out.innerHTML = `<p class="check"><span class="no">Problem:</span> ${esc(err.message)}</p>`;
  } finally { button.disabled = false; }
}
$("#check-pico").addEventListener("click", (e) => hardwareCheck("pico", e.target));
$("#check-camera").addEventListener("click", (e) => hardwareCheck("camera", e.target));

// ------------------------------------------------------------------ progress
function secs(s) { return s < 60 ? Math.max(0, Math.round(s)) + " s" : Math.round(s / 60) + " min"; }

function progressBox(batchId) {
  const s = state.status;
  if (!s || !batchId) return "";
  const p = s.batches[batchId];
  const cur = s.marking.current && s.marking.current.batch === batchId ? s.marking.current : null;
  if (!p || !p.total || (!p.queued && !cur)) return "";
  const done = p.done + p.errors;
  const perSheet = (s.marking.sec_per_line || 2.7) * 4 + 1;      // about 4 written lines a page
  let now = "Waiting for the next sheet...";
  let inner = 0;
  if (cur) {
    const eta = cur.stage_eta;
    inner = eta ? Math.min(98, 100 * cur.stage_elapsed / eta) : 50;
    now = `<b>${esc(cur.file)}</b>: ${esc(cur.stage)}${cur.detail ? " (" + esc(cur.detail) + ")" : ""}` +
          (eta ? `, about ${secs(eta - cur.stage_elapsed)} left` : "");
  } else if (s.marking.models !== "ready") {
    now = esc(s.marking.models) + "... (the first time, the models are downloaded, about 2 GB)";
  }
  return `<div class="progress-box">
    <div class="row" style="justify-content:space-between"><b>Marking ${done} of ${p.total} sheet(s)</b>
      <span class="hint">about ${secs(p.queued * perSheet)} left</span></div>
    <div class="meter"><div style="width:${Math.round(100 * done / p.total)}%"></div></div>
    <div class="hint">${now}</div>
    ${cur ? `<div class="meter thin live"><div style="width:${Math.round(inner)}%"></div></div>` : ""}
  </div>`;
}

function renderStatus() {
  const s = state.status;
  if (!s) return;
  const chips = [];
  chips.push(s.pico.found ? `<span class="chip ok">Pico on ${esc(s.pico.port)}</span>`
                          : '<span class="chip">Pico not connected</span>');
  chips.push(s.classifier.fine_tuned ? '<span class="chip ok">Fine-tuned classifier</span>'
    : '<span class="chip warn" title="Train the model and put it in the model folder">General classifier</span>');
  if (s.marking.error) chips.push(`<span class="chip bad" title="${esc(s.marking.error)}">Marking error</span>`);
  else if (s.marking.models !== "ready") chips.push(`<span class="chip warn">${esc(s.marking.models)}</span>`);
  else if (s.marking.pending) chips.push(`<span class="chip warn">Marking ${s.marking.pending} sheet(s)</span>`);
  $("#chips").innerHTML = chips.join("");

  const scan = s.scan;
  const running = scan.state === "running" || scan.state === "paused";
  $("#scan-start").hidden = running;
  $("#scan-stop").hidden = !running;
  $("#scan-resume").hidden = scan.state !== "paused";
  const msg = $("#scan-message");
  msg.className = "note" + (scan.state === "error" ? " bad" : scan.state === "paused" ? " warn" : "");
  msg.innerHTML = esc(scan.message) + (scan.state === "finished" && scan.batch
    ? ' <a href="#" id="go-review">Open in Review</a>' : "");
  if (scan.log.length) {
    const log = $("#scan-log");
    const text = scan.log.join("\n");
    if (log.textContent !== text) { log.textContent = text; log.scrollTop = log.scrollHeight; }
  }
  const scanBatch = scan.batch || state.batchId;
  $("#scan-progress").innerHTML = `
    <div class="progress">
      <div class="stat"><b>${scan.count}</b><span>sheets scanned</span></div>
      <div class="stat"><b>${s.marking.pending}</b><span>waiting to be marked</span></div>
      <div class="stat"><b>${esc(scan.state)}</b><span>scanner${scan.simulate ? " (simulation)" : ""}</span></div>
    </div>` + progressBox(scanBatch);
  $("#review-progress").innerHTML = state.tab === "review" ? progressBox(state.batchId) : "";
}
document.addEventListener("click", (e) => {
  if (e.target.id === "go-review") { e.preventDefault(); showTab("review"); }
});

// ------------------------------------------------------------------ batches
async function loadBatches() {
  state.batches = await api("/batches");
  if (!state.batchId || !state.batches.some((b) => b.id === state.batchId)) {
    state.batchId = state.batches.length ? state.batches[0].id : null;
  }
  const html = state.batches.map((b) =>
    `<option value="${esc(b.id)}">${esc(b.name)} - ${esc(b.exam)} (${esc(b.created.replace("T", " "))})</option>`
  ).join("") || '<option value="">No batches yet</option>';
  $$(".batch-select").forEach((sel) => {
    if (sel.dataset.html !== html) { sel.innerHTML = html; sel.dataset.html = html; }
    sel.value = state.batchId || "";
  });
  await loadResults(true);
}
$$(".batch-select").forEach((sel) => sel.addEventListener("change", () => {
  state.batchId = sel.value;
  state.studentId = null;
  loadBatches().catch(fail);
}));

async function loadResults(force = false) {
  if (!state.batchId) {
    state.results = null;
    renderReview();
    renderResults();
    return;
  }
  const headers = !force && state.etag && state.results && state.results.id === state.batchId
    ? { "If-None-Match": state.etag } : {};
  const r = await fetch("/api/batches/" + state.batchId, { headers, cache: "no-store" });
  if (r.status === 304 || !r.ok) return;
  // do not redraw under the teacher's cursor
  if (!force && $("#student-detail").contains(document.activeElement) &&
      ["TEXTAREA", "INPUT", "SELECT"].includes(document.activeElement.tagName)) return;
  state.etag = r.headers.get("ETag");
  state.results = await r.json();
  renderReview();
  renderResults();
}

const outOf = () => state.results.exam.questions.reduce((s, q) => s + qMarks(q), 0);

// ------------------------------------------------------------------ review
function writtenAnswer(q, a) {
  return `
    <label>Recognised text${a.edited ? " (edited by you)" : ""}
      <textarea data-f="text" rows="2">${esc(a.text)}</textarea></label>
    <button class="btn small" data-act="retext">Save text and mark again</button>
    <div style="margin-top:10px">
    ${q.points.map((p, k) => {
      const pt = a.points[k];
      const eff = pt.override || pt.verdict;
      const model = pt.verdict === "blank" ? "no answer written"
        : `model: ${LABEL[pt.verdict].toLowerCase()}, ${Math.round(pt.confidence * 100)}% sure`;
      return `
      <div class="kp" data-p="${k}">
        <div>${esc(p.text)}<small>${model}${pt.override ? " - changed by you" : ""}</small></div>
        <select data-f="verdict" class="v-${esc(eff)}">
          ${eff === "blank" ? '<option value="" selected>Blank</option>' : ""}
          ${["supports", "contradicts", "neither"].map((v) =>
            `<option value="${v}" ${v === eff ? "selected" : ""}>${LABEL[v]}</option>`).join("")}
        </select>
        <div class="marks">${eff === "supports" ? num(p.marks) : 0} / ${num(p.marks)}</div>
      </div>`;
    }).join("")}
    </div>`;
}

function mcqAnswer(q, a) {
  const read = a.several && a.fills
    ? a.fills.map((f, k) => (f >= 0.3 ? LETTERS[k] : null)).filter(Boolean).join(" and ") + " (more than one bubble filled)"
    : a.choice === null || a.choice === undefined ? "blank" : LETTERS[a.choice];
  const overridden = a.override !== null && a.override !== undefined;
  const eff = overridden ? a.override : a.choice;
  const undecided = a.several && !overridden;
  return `
    <div class="choices">
      ${q.options.map((o, k) => `<div class="choice ${k === q.answer ? "right" : ""} ${!undecided && k === eff ? "picked" : ""}">
        <b>${LETTERS[k]}</b> ${esc(o)}<small>${k === q.answer ? "correct answer" : ""}${
          a.fills ? ` &middot; ${Math.round(100 * a.fills[k])}% filled` : ""}</small></div>`).join("")}
    </div>
    <label style="margin-top:10px">Student's answer${a.several ? " (several bubbles were filled)" : ""}${
      a.override !== null && a.override !== undefined ? " - changed by you" : ""}
      <select data-f="choice">
        ${undecided ? '<option value="" selected disabled>Several filled: choose one</option>' : ""}
        <option value="-1" ${!undecided && (eff === null || eff === undefined || eff < 0) ? "selected" : ""}>Blank</option>
        ${q.options.map((o, k) => `<option value="${k}" ${!undecided && k === eff ? "selected" : ""}>${LETTERS[k]}: ${esc(o)}</option>`).join("")}
      </select></label>
    <p class="hint">Read from the sheet: ${read}.</p>`;
}

function renderReview() {
  const r = state.results;
  const list = $("#student-list"), detail = $("#student-detail"), errors = $("#sheet-errors");
  if (!r) {
    list.innerHTML = "";
    errors.innerHTML = "";
    $("#review-summary").textContent = "";
    $("#remark").hidden = true;
    detail.innerHTML = '<div class="card empty">Nothing marked yet. Scan sheets, or ask students to use the student page.</div>';
    return;
  }
  const waiting = r.sheets.filter((s) => s.status === "queued").length;
  const flags = r.students.reduce((s, x) => s + x.flags, 0);
  $("#review-summary").textContent = `${r.students.length} student(s), ${flags} answer(s) to check` +
    (waiting ? `, ${waiting} sheet(s) still being marked` : "");
  $("#remark").hidden = !r.sheets.length || waiting > 0;
  if (!r.students.some((s) => s.id === state.studentId)) {
    state.studentId = r.students.length ? r.students[0].id : null;
  }
  list.innerHTML = r.students.map((s) => `
    <button class="item ${s.id === state.studentId ? "active" : ""}" data-id="${s.id}">
      <span>${esc(s.name || "Student " + s.id)}
        <small>${num(s.total)} / ${num(outOf())}${s.source === "online" ? " &middot; online" : ""}${
          s.flags ? ` <span class="flag">- ${s.flags} to check</span>` : ""}</small></span>
    </button>`).join("") || `<div class="empty">${waiting ? "Marking the first sheet..." : "No students."}</div>`;
  const bad = r.sheets.filter((s) => s.status === "error");
  errors.innerHTML = bad.length ? `<hr><h3>Unreadable sheets</h3>` + bad.map((s) => `
    <p class="hint"><a target="_blank" href="/api/batches/${esc(r.id)}/file/${esc(s.file)}">${esc(s.file)}</a>:
    ${esc(s.error)}</p>`).join("") : "";

  const st = r.students.find((s) => s.id === state.studentId);
  if (!st) {
    detail.innerHTML = `<div class="card empty">${waiting ? "Marking in progress..." : "No student selected."}</div>`;
    return;
  }
  const file = (p) => `/api/batches/${esc(r.id)}/file/${esc(p)}`;
  detail.innerHTML = `
  <div class="stack">
    <div class="card">
      <div class="answer-head">
        <label style="flex:1;margin:0">Student name${st.source === "online" ? " (typed on the student page)" : " (as read from the sheet; correct it if needed)"}
          <input id="st-name" value="${esc(st.name)}" placeholder="Student ${st.id}"></label>
        <div style="text-align:right"><div class="total">${num(st.total)} / ${num(outOf())}</div>
          <span class="hint">${st.flags ? st.flags + " answer(s) to check" : "nothing to check"}</span></div>
      </div>
      ${st.sheets.length ? `<div class="pages">${st.sheets.map((f) =>
        `<a target="_blank" href="${file("pages/" + f)}" title="Open the scanned page"><img src="${file("pages/" + f)}" alt="Scanned page"></a>`).join("")}</div>` : ""}
    </div>
    ${r.exam.questions.map((q, i) => {
      const a = st.answers[q.id];
      if (!a) return `<div class="answer"><b>Q${i + 1}. ${esc(q.text)}</b><p class="hint">This page has not been scanned for this student.</p></div>`;
      return `
      <div class="answer ${a.flagged ? "flagged" : ""}" data-q="${esc(q.id)}">
        <div class="answer-head">
          <b>Q${i + 1}. ${esc(q.text)} ${isMcq(q) ? '<span class="tag mcq">MCQ</span>' : ""}</b>
          <span class="row" style="flex-wrap:nowrap">${a.flagged ? '<span class="flag">Check</span>' : ""}
            <span class="badge v-${esc(a.verdict)}">${LABEL[a.verdict] || esc(a.verdict)}</span>
            <b>${num(a.marks)} / ${num(qMarks(q))}</b></span>
        </div>
        ${a.crop ? `<img class="crop" src="${file(a.crop)}" alt="The student's answer on the sheet">` : ""}
        ${isMcq(q) ? mcqAnswer(q, a) : writtenAnswer(q, a)}
      </div>`;
    }).join("")}
  </div>`;
}

$("#student-list").addEventListener("click", (e) => {
  const item = e.target.closest(".item");
  if (!item) return;
  state.studentId = +item.dataset.id;
  renderReview();
  window.scrollTo({ top: 0 });
});

async function sendAnswer(qid, body) {
  await api(`/batches/${state.batchId}/students/${state.studentId}/answers/${qid}`, { json: body });
  await loadResults(true);
}

$("#student-detail").addEventListener("click", async (e) => {
  if (e.target.dataset.act !== "retext") return;
  const card = e.target.closest(".answer");
  e.target.disabled = true;
  e.target.textContent = "Marking...";
  try {
    await sendAnswer(card.dataset.q, { text: $('[data-f="text"]', card).value });
    toast("Marked again.");
  } catch (err) { fail(err); loadResults(true); }
});

$("#student-detail").addEventListener("change", async (e) => {
  try {
    if (e.target.id === "st-name") {
      await api(`/batches/${state.batchId}/students/${state.studentId}`, { json: { name: e.target.value } });
      await loadResults(true);
    } else if (e.target.dataset.f === "verdict" && e.target.value) {
      const card = e.target.closest(".answer");
      await sendAnswer(card.dataset.q, { point: +e.target.closest(".kp").dataset.p, override: e.target.value });
    } else if (e.target.dataset.f === "choice" && e.target.value !== "") {
      const card = e.target.closest(".answer");
      await sendAnswer(card.dataset.q, { choice: +e.target.value });
    }
  } catch (err) { fail(err); }
});

$("#remark").addEventListener("click", async () => {
  if (!confirm("Mark every sheet in this batch again? Corrections you made in this batch will be replaced.")) return;
  try {
    const r = await api(`/batches/${state.batchId}/remark`, { json: {} });
    toast(`Marking ${r.sheets} sheet(s) again.`);
    state.studentId = null;
    await loadResults(true);
    poll();
  } catch (err) { fail(err); }
});

// ------------------------------------------------------------------ results
function renderResults() {
  const r = state.results;
  const box = $("#results-table");
  const link = $("#export-link");
  link.hidden = !r;
  if (!r || !r.students.length) {
    box.innerHTML = '<div class="empty">No marks yet.</div>';
    return;
  }
  link.href = `/api/batches/${r.id}/export.csv`;
  const qs = r.exam.questions;
  const max = outOf();
  const avg = r.students.reduce((s, x) => s + x.total, 0) / r.students.length;
  box.innerHTML = `<div class="table-wrap"><table>
    <thead><tr><th>#</th><th>Student</th>${qs.map((q, i) =>
      `<th title="${esc(q.text)}">Q${i + 1}${isMcq(q) ? " (MCQ)" : ""}<br>/${num(qMarks(q))}</th>`).join("")}
      <th>Total<br>/${num(max)}</th><th>%</th><th>To check</th></tr></thead>
    <tbody>${r.students.map((s) => `<tr>
      <td>${s.id}</td><td>${esc(s.name || "Student " + s.id)}</td>
      ${qs.map((q) => {
        const a = s.answers[q.id];
        return a ? `<td><span class="badge v-${esc(a.verdict)}" title="${LABEL[a.verdict] || ""}">${num(a.marks)}</span></td>` : "<td>-</td>";
      }).join("")}
      <td class="t">${num(s.total)}</td><td>${max ? Math.round(100 * s.total / max) : 0}%</td>
      <td>${s.flags ? `<span class="flag">${s.flags}</span>` : ""}</td></tr>`).join("")}</tbody>
    <tfoot><tr><td colspan="${qs.length + 2}">Class average</td>
      <td>${num(avg)}</td><td>${max ? Math.round(100 * avg / max) : 0}%</td><td></td></tr></tfoot>
  </table></div>
  <p class="hint">Colours: green = supports the model answer or correct option, red = contradicts it or wrong
    option, blue = partly supports, amber = neither or several bubbles filled, grey = blank.</p>`;
}

// ------------------------------------------------------------------ live updates
async function poll() {
  try {
    state.status = await api("/status");
    renderStatus();
    const live = state.status.marking.pending || state.status.scan.state === "running";
    if (state.tab === "review" || state.tab === "results") {
      if (live && !state.batches.some((b) => b.id === state.batchId)) await loadBatches();
      else await loadResults();
    }
  } catch (e) { /* server restarting; try again next time */ }
}

loadExams().then(async () => {
  if (state.exams.length) {
    state.exam = await api("/exams/" + state.exams[0].id);
    loadExams();
  }
  renderEditor();
}).catch(fail);
poll();
setInterval(poll, 1500);
