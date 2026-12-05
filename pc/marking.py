"""Turns a sheet photo into marks: straighten the page, cut out each answer,
read the handwriting or the filled bubbles, compare written answers with the
model answer, write results.json. Also marks answers typed on the student page.

Sheets are marked one at a time by a background worker, so scanning never
waits for the (slower) reading and marking."""
import os
import queue
import threading
import time
import traceback

import cv2
from PIL import Image

import grader
import ocr
import settings as S
import sheet
import storage

BLANK_INK = 0.004        # a line with less ink than this is treated as empty

_jobs = queue.Queue()
state = {"models": "not loaded", "error": None, "current": None,
         "sec_per_line": None}       # running average, learned while marking


# ------------------------------------------------------------------ models
def load_models():
    """Load both models once, in the background, when the server starts, so
    the first sheet does not wait for them."""
    try:
        state["models"] = "loading the handwriting reader"
        reader = ocr.get_reader()
        state["models"] = "loading the classifier"
        grader.get_grader()
        state["models"] = "ready"
        if state["sec_per_line"] is None:
            state["sec_per_line"] = 0.2 if reader.device == "cuda" else 2.7
    except Exception as e:                   # shown on the website; marking retries later
        traceback.print_exc()
        state["models"] = "not loaded"
        state["error"] = "Could not load the models: %s" % e


def _set_stage(stage, detail="", eta=None):
    cur = state["current"]
    if cur is not None:
        cur.update(stage=stage, detail=detail, stage_started=time.time(), stage_eta=eta)


# ------------------------------------------------------------------ marks
def mark_points(question, text):
    """Fresh verdicts for every key point of a written question."""
    text = (text or "").strip()
    if not text:
        return [{"verdict": "blank", "confidence": 1.0, "probs": {}, "override": None}
                for _ in question["points"]]
    verdicts = grader.get_grader().classify([(text, p["text"]) for p in question["points"]])
    for v in verdicts:
        v["override"] = None
    return verdicts


def summarise(answer, question):
    """Work out marks, overall verdict and the review flag of a written answer."""
    marks, effective, unsure = 0.0, [], False
    for point, result in zip(question["points"], answer["points"]):
        verdict = result.get("override") or result["verdict"]
        effective.append(verdict)
        if verdict == "supports":
            marks += point["marks"]
        if not result.get("override") and (verdict == "neither" or (
                verdict != "blank" and result["confidence"] < S.REVIEW_BELOW)):
            unsure = True
    if all(v == "blank" for v in effective):
        overall = "blank"
    elif "contradicts" in effective:
        overall = "contradicts"
    elif all(v == "supports" for v in effective):
        overall = "supports"
    elif "supports" in effective:
        overall = "partial"
    else:
        overall = "neither"
    answer.update(marks=marks, verdict=overall, flagged=unsure)
    return answer


def summarise_mcq(answer, question):
    """Marks for a multiple-choice answer. `override` is the teacher's choice
    (an option number, or -1 for blank); None means the reading stands."""
    override = answer.get("override")
    choice = override if override is not None else answer.get("choice")
    if choice is None or choice < 0:
        verdict = "blank"
    elif override is None and answer.get("several"):
        verdict = "several"
    elif choice == question["answer"]:
        verdict = "correct"
    else:
        verdict = "wrong"
    answer.update(marks=question["marks"] if verdict == "correct" else 0.0, verdict=verdict,
                  flagged=verdict == "several")
    return answer


def mcq_answer(question, choice, several=False, fills=None):
    answer = {"type": "mcq", "choice": choice, "several": several, "override": None}
    if fills is not None:
        answer["fills"] = [round(f, 2) for f in fills]
    return summarise_mcq(answer, question)


def written_answer(question, text, **extra):
    answer = {"type": "written", "text": text, "ocr_text": text, "edited": False,
              "points": mark_points(question, text)}
    answer.update(extra)
    return summarise(answer, question)


def total(student):
    student["total"] = sum(a["marks"] for a in student["answers"].values())
    student["flags"] = sum(1 for a in student["answers"].values() if a["flagged"])


def _question(results, qid):
    return next(q for q in results["exam"]["questions"] if q["id"] == qid)


def regrade(results, student, qid, text):
    question = _question(results, qid)
    answer = student["answers"][qid]
    answer["text"] = text.strip()
    answer["edited"] = answer["text"] != answer.get("ocr_text", "")
    answer["points"] = mark_points(question, answer["text"])
    summarise(answer, question)
    total(student)


def set_override(results, student, qid, index, verdict):
    question = _question(results, qid)
    answer = student["answers"][qid]
    point = answer["points"][index]
    point["override"] = verdict if verdict and verdict != point["verdict"] else None
    if answer["text"]:
        storage.save_correction(answer["text"], question["points"][index]["text"], point["override"])
    summarise(answer, question)
    total(student)


def set_choice(results, student, qid, choice):
    """The teacher's reading of a bubble answer (-1 = blank, None = undo)."""
    question = _question(results, qid)
    answer = student["answers"][qid]
    answer["override"] = None if choice is None or choice == answer.get("choice") else choice
    summarise_mcq(answer, question)
    total(student)


# ------------------------------------------------------------------ online answers
def mark_online(exam, name, given):
    """Mark answers typed on the student page. Returns the stored student."""
    answers = {}
    for q in exam["questions"]:
        value = given.get(q["id"])
        if storage.is_mcq(q):
            try:
                choice = int(value)
            except (TypeError, ValueError):
                choice = None
            if choice is not None and not 0 <= choice < len(q["options"]):
                choice = None
            answers[q["id"]] = mcq_answer(q, choice)
        else:
            answers[q["id"]] = written_answer(q, str(value or "").strip()[:2000])
    batch_id = storage.online_batch(exam)
    with storage.LOCK:
        results = storage.load_results(batch_id)
        student = {"id": len(results["students"]) + 1, "name": name, "sheets": [],
                   "source": "online", "answers": answers,
                   "submitted": time.strftime("%Y-%m-%dT%H:%M:%S")}
        total(student)
        results["students"].append(student)
        storage.save_results(batch_id, results)
    return batch_id, student


# ------------------------------------------------------------------ one sheet
def process(batch_id, filename):
    folder = storage.batch_dir(batch_id)
    _set_stage("finding the page")
    image = cv2.imread(str(folder / filename))
    if image is None:
        raise sheet.SheetError("The photo could not be opened.")
    exam = storage.load_results(batch_id)["exam"]
    pages = sheet.layout(exam)
    page_index, warped = sheet.locate(image)
    if page_index >= len(pages):
        raise sheet.SheetError("This sheet is page %d, but the exam has %d page(s). "
                               "Was it printed for another exam?" % (page_index + 1, len(pages)))
    page = pages[page_index]
    os.makedirs(folder / "pages", exist_ok=True)
    os.makedirs(folder / "crops", exist_ok=True)
    cv2.imwrite(str(folder / "pages" / filename), warped, [cv2.IMWRITE_JPEG_QUALITY, 88])

    # cut out every non-empty writing line, and read the bubbles
    _set_stage("cutting out the answers")
    stem = os.path.splitext(filename)[0]
    line_images, owners = [], []
    if page_index == 0:
        x, y, w, h = page["name_box"]
        img, ink = sheet.clean(sheet.crop(warped, [x + 18, y + 1, w - 20, h - 2]))
        if ink >= BLANK_INK:
            line_images.append(Image.fromarray(img))
            owners.append("name")
    by_id = {q["id"]: q for q in exam["questions"]}
    crops, answers = {}, {}
    for q in page["questions"]:
        crop_name = "crops/%s_%s.jpg" % (stem, q["id"])
        region = q["box"] if q["type"] == "mcq" else q["write"]
        cv2.imwrite(str(folder / crop_name), sheet.crop(warped, region), [cv2.IMWRITE_JPEG_QUALITY, 88])
        crops[q["id"]] = crop_name
        if q["type"] == "mcq":
            fills = sheet.bubble_fills(warped, q["bubbles"])
            choice, several = sheet.read_choice(fills)
            answers[q["id"]] = mcq_answer(by_id[q["id"]], choice, several, fills)
            answers[q["id"]]["crop"] = crop_name
            continue
        for rect in q["lines"]:
            img, ink = sheet.clean(sheet.crop(warped, rect))
            if ink >= BLANK_INK:
                line_images.append(Image.fromarray(img))
                owners.append(q["id"])

    n = len(line_images)
    if n:
        per_line = state["sec_per_line"] or 2.7
        _set_stage("reading handwriting", "%d line%s" % (n, "" if n == 1 else "s"), n * per_line)
        reader = ocr.get_reader()
        started = time.time()
        texts = reader.read(line_images)
        took = (time.time() - started) / n
        state["sec_per_line"] = took if state["sec_per_line"] is None else (
            0.7 * state["sec_per_line"] + 0.3 * took)
    else:
        texts = []
    read = {}
    for owner, text in zip(owners, texts):
        read[owner] = (read.get(owner, "") + " " + text).strip()

    _set_stage("comparing with the model answers")
    for q in page["questions"]:
        if q["type"] != "mcq":
            text = read.get(q["id"], "")
            answers[q["id"]] = written_answer(by_id[q["id"]], text, crop=crops[q["id"]])

    _set_stage("saving")
    with storage.LOCK:
        results = storage.load_results(batch_id)
        students = results["students"]
        if page_index == 0 or not students:
            student = {"id": len(students) + 1, "name": read.get("name", ""),
                       "sheets": [], "answers": {}}
            students.append(student)
        else:
            student = students[-1]
        student["sheets"].append(filename)
        student["answers"].update(answers)
        total(student)
        for s in results["sheets"]:
            if s["file"] == filename:
                s.update(status="done", page=page_index + 1, student=student["id"])
                s.pop("error", None)
        storage.save_results(batch_id, results)


def _fail(batch_id, filename, message):
    with storage.LOCK:
        results = storage.load_results(batch_id)
        for s in results["sheets"]:
            if s["file"] == filename:
                s.update(status="error", error=message)
        storage.save_results(batch_id, results)


def _worker():
    while True:
        batch_id, filename = _jobs.get()
        state["current"] = {"batch": batch_id, "file": filename, "started": time.time(),
                            "stage": "starting", "detail": "", "stage_started": time.time(),
                            "stage_eta": None}
        try:
            process(batch_id, filename)
            state["error"] = None
            if ocr._reader is not None and grader._grader is not None:
                state["models"] = "ready"
        except sheet.SheetError as e:
            _fail(batch_id, filename, str(e))
        except Exception as e:                       # keep the worker alive
            traceback.print_exc()
            state["error"] = "%s: %s" % (type(e).__name__, e)
            try:
                _fail(batch_id, filename, "Marking failed: %s" % e)
            except Exception:
                pass
        finally:
            state["current"] = None
            _jobs.task_done()


def enqueue(batch_id, filename, warning=""):
    with storage.LOCK:
        results = storage.load_results(batch_id)
        results["sheets"].append({"file": filename, "status": "queued", "warning": warning})
        storage.save_results(batch_id, results)
    _jobs.put((batch_id, filename))


def remark(batch_id):
    """Mark every sheet of a batch again (for example with a newly trained
    model). The teacher's corrections in this batch are replaced."""
    with storage.LOCK:
        results = storage.load_results(batch_id)
        if any(s["status"] == "queued" for s in results["sheets"]):
            raise RuntimeError("This batch is still being marked.")
        if not results["sheets"]:
            raise RuntimeError("This batch has no scanned sheets to mark again.")
        results["students"] = []
        for s in results["sheets"]:
            s["status"] = "queued"
            s.pop("error", None)
        storage.save_results(batch_id, results)
        files = [s["file"] for s in results["sheets"]]
    for f in files:
        _jobs.put((batch_id, f))
    return len(files)


def requeue_unfinished():
    """After a restart, pick up sheets that were scanned but not yet marked."""
    for b in storage.list_batches():
        if b["pending"]:
            for s in storage.load_results(b["id"])["sheets"]:
                if s["status"] == "queued":
                    _jobs.put((b["id"], s["file"]))


def pending():
    return _jobs.unfinished_tasks


def progress():
    """What the marking worker is doing now, for the website."""
    cur = state["current"]
    out = {"pending": pending(), "models": state["models"], "error": state["error"],
           "sec_per_line": state["sec_per_line"], "current": None}
    if cur:
        now = time.time()
        eta = cur.get("stage_eta")
        out["current"] = {
            "batch": cur["batch"], "file": cur["file"], "stage": cur["stage"],
            "detail": cur["detail"], "elapsed": round(now - cur["started"], 1),
            "stage_elapsed": round(now - cur["stage_started"], 1),
            "stage_eta": round(eta, 1) if eta else None}
    return out


def start():
    threading.Thread(target=load_models, daemon=True, name="load-models").start()
    threading.Thread(target=_worker, daemon=True, name="marking").start()
    requeue_unfinished()
