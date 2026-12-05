"""Plain-file storage: exams are JSON files, each batch is a folder with
its sheet photos, manifest.csv and results.json. No database."""
import csv
import datetime
import json
import os
import re
import threading

import settings as S

LOCK = threading.RLock()
ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,80}$")
MAX_LINES = 12
MAX_OPTIONS = 6


def check_id(value):
    if not isinstance(value, str) or not ID_RE.match(value):
        raise ValueError("bad id")
    return value


def slug(text, fallback="item"):
    out = re.sub(r"[^A-Za-z0-9]+", "-", str(text or "")).strip("-").lower()[:50]
    return out or fallback


def read_json(path, default=None):
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except FileNotFoundError:
        return default


def write_json(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = str(path) + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=1, ensure_ascii=False)
    os.replace(tmp, path)


# ------------------------------------------------------------------ exams
def _number(value, default):
    try:
        return float(value)
    except (TypeError, ValueError):
        return default


def clean_question(q, n):
    """Validate one question: type "written" (model-answer key points, read
    from handwriting) or "mcq" (options with one correct answer, read from
    filled bubbles)."""
    text = str(q.get("text") or "").strip()
    if not text:
        raise ValueError("Question %d has no question text." % n)
    qtype = q.get("type") or "written"
    if qtype == "mcq":
        options, answer = [], None
        for i, option in enumerate(q.get("options") or []):
            option = str(option or "").strip()
            if option:
                if str(i) == str(q.get("answer")):
                    answer = len(options)
                options.append(option)
        if not 2 <= len(options) <= MAX_OPTIONS:
            raise ValueError("Question %d: a multiple-choice question needs 2 to %d options."
                             % (n, MAX_OPTIONS))
        if answer is None:
            raise ValueError("Question %d: choose which option is the correct answer." % n)
        marks = _number(q.get("marks"), 1)
        if marks <= 0:
            raise ValueError("Question %d: the marks must be above 0." % n)
        return {"id": "q%d" % n, "type": "mcq", "text": text, "options": options,
                "answer": answer, "marks": marks}
    points = []
    for p in q.get("points") or []:
        ptext = str(p.get("text") or "").strip()
        if not ptext:
            continue
        marks = _number(p.get("marks"), 0)
        if marks <= 0:
            raise ValueError("Question %d: every key point needs marks above 0." % n)
        points.append({"text": ptext, "marks": marks})
    if not points:
        raise ValueError("Question %d needs at least one model answer key point." % n)
    lines = int(_number(q.get("lines"), 4))
    return {"id": "q%d" % n, "type": "written", "text": text,
            "lines": max(1, min(MAX_LINES, lines)), "points": points}


def clean_exam(raw):
    """Validate an exam coming from the website and return a tidy copy."""
    title = str(raw.get("title") or "").strip()
    if not title:
        raise ValueError("The exam needs a title.")
    questions = [clean_question(q, n) for n, q in enumerate(raw.get("questions") or [], 1)]
    if not questions:
        raise ValueError("The exam needs at least one question.")
    exam = {"title": title, "subject": str(raw.get("subject") or "Biology").strip(),
            "questions": questions}
    if raw.get("sim_answers"):
        exam["sim_answers"] = raw["sim_answers"]
    return exam


def is_mcq(q):
    return q.get("type") == "mcq"


def question_marks(q):
    return q["marks"] if is_mcq(q) else sum(p["marks"] for p in q["points"])


def exam_path(exam_id):
    return S.EXAMS / (check_id(exam_id) + ".json")


def list_exams():
    out = []
    if S.EXAMS.is_dir():
        for p in sorted(S.EXAMS.glob("*.json")):
            exam = read_json(p)
            if exam:
                out.append({"id": p.stem, "title": exam.get("title", p.stem),
                            "questions": len(exam.get("questions", [])),
                            "marks": exam_marks(exam)})
    return out


def load_exam(exam_id):
    exam = read_json(exam_path(exam_id))
    if exam is None:
        raise KeyError(exam_id)
    exam["id"] = exam_id
    return exam


def save_exam(raw, exam_id=None):
    exam = clean_exam(raw)
    with LOCK:
        if not exam_id:
            base = slug(exam["title"], "exam")
            exam_id, k = base, 2
            while exam_path(exam_id).exists():
                exam_id, k = "%s-%d" % (base, k), k + 1
        write_json(exam_path(exam_id), exam)
    exam["id"] = exam_id
    return exam


def delete_exam(exam_id):
    path = exam_path(exam_id)
    if path.exists():
        path.unlink()


def exam_marks(exam):
    return sum(question_marks(q) for q in exam.get("questions", []))


# ------------------------------------------------------------------ batches
def batch_dir(batch_id):
    return S.SCANS / check_id(batch_id)


def new_batch(name, exam):
    stamp = datetime.datetime.now().strftime("%Y%m%d-%H%M%S")
    batch_id = "%s_%s" % (slug(name, "batch"), stamp)
    folder = batch_dir(batch_id)
    os.makedirs(folder, exist_ok=True)
    with open(folder / "manifest.csv", "w", newline="") as f:
        csv.writer(f).writerow(["sheet", "file", "time", "length_mm", "sharpness", "warning"])
    exam = {k: v for k, v in exam.items() if k != "sim_answers"}
    results = {"id": batch_id, "name": name or "batch",
               "created": datetime.datetime.now().isoformat(timespec="seconds"),
               "exam": exam, "sheets": [], "students": []}
    save_results(batch_id, results)
    return batch_id


def add_manifest_row(batch_id, row):
    with LOCK, open(batch_dir(batch_id) / "manifest.csv", "a", newline="") as f:
        csv.writer(f).writerow(row)


def load_results(batch_id):
    results = read_json(batch_dir(batch_id) / "results.json")
    if results is None:
        raise KeyError(batch_id)
    return results


def save_results(batch_id, results):
    with LOCK:
        write_json(batch_dir(batch_id) / "results.json", results)


def list_batches():
    out = []
    if S.SCANS.is_dir():
        for p in S.SCANS.iterdir():
            r = read_json(p / "results.json") if p.is_dir() else None
            if r:
                sheets = r.get("sheets", [])
                out.append({"id": r["id"], "name": r.get("name", ""), "created": r.get("created", ""),
                            "exam": r["exam"].get("title", ""), "sheets": len(sheets),
                            "pending": sum(1 for s in sheets if s["status"] == "queued"),
                            "students": len(r.get("students", []))})
    out.sort(key=lambda b: b["created"], reverse=True)
    return out


def online_batch(exam):
    """The batch that collects online answers to this exam. A new one starts
    whenever the exam's questions change, so marks always match the questions."""
    import hashlib
    exam = {k: v for k, v in exam.items() if k not in ("sim_answers", "id")}
    digest = hashlib.sha1(json.dumps(exam["questions"], sort_keys=True).encode()).hexdigest()[:8]
    batch_id = "online-%s-%s" % (slug(exam["title"], "exam")[:40], digest)
    with LOCK:
        if read_json(batch_dir(batch_id) / "results.json") is None:
            save_results(batch_id, {
                "id": batch_id, "name": "Online answers",
                "created": datetime.datetime.now().isoformat(timespec="seconds"),
                "exam": exam, "online": True, "sheets": [], "students": []})
    return batch_id


def batch_progress(batch_id):
    """How far marking of a batch has got."""
    try:
        sheets = load_results(batch_id)["sheets"]
    except (KeyError, ValueError):
        return None
    count = lambda status: sum(1 for s in sheets if s["status"] == status)
    return {"batch": batch_id, "total": len(sheets), "done": count("done"),
            "queued": count("queued"), "errors": count("error")}


# ------------------------------------------------------------------ corrections
def save_correction(student_answer, reference_answer, label):
    """Remember a verdict the teacher corrected (label None removes it).
    The Colab notebook can train on this file."""
    with LOCK:
        rows = []
        if S.CORRECTIONS.exists():
            with open(S.CORRECTIONS, newline="", encoding="utf-8") as f:
                rows = [r for r in csv.reader(f)][1:]
        rows = [r for r in rows if r[:2] != [student_answer, reference_answer]]
        if label:
            rows.append([student_answer, reference_answer, label])
        os.makedirs(S.DATA, exist_ok=True)
        with open(S.CORRECTIONS, "w", newline="", encoding="utf-8") as f:
            w = csv.writer(f)
            w.writerow(["student_answer", "reference_answer", "label"])
            w.writerows(rows)
