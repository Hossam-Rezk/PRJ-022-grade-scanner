# PRJ-022 Grade Scanner: marking website

Scans handwritten biology answer sheets, reads the handwriting, and marks each answer by
deciding whether it **supports**, **contradicts**, or does **neither** for the teacher's
model answer. Multiple-choice questions are read from filled bubbles, and students can also
answer an exam on the website and get their marks and the correct answers straight away.

## Get the code

The trained model weights (`model/prj022_model/model.safetensors`, about 330 MB) are stored with
Git LFS. Install it once with `git lfs install` before cloning; otherwise that file is only a small
pointer and the website falls back to the general-purpose model.

## Start

1. Plug the Pico into the laptop with the USB cable and close Thonny.
2. Double-click **`setup_pico.bat`** (once, or after changing the files in `pico`).
3. Double-click **`start_server.bat`**. The first run installs what it needs, then the
   website opens at http://127.0.0.1:8022.

On the first run the handwriting reader and the classifier are downloaded (about 2 GB).
After that no internet is needed. Both models load in the background when the server starts.

## Use

1. **Exams**: add questions of two kinds.
   - **Written answer**: the model answer is one or more key points, each a full sentence
     with its marks.
   - **Multiple choice**: 2 to 6 options; tick the correct one and set the marks. On the
     printed sheet each option has a bubble to fill in.

   Print the answer sheet (PDF) at 100% scale on A4.
2. **Scan**: put the filled sheets in the tray and press Start. "Simulation" shows the
   whole flow with no hardware. Photos taken another way can be uploaded instead.
   "Check the Pico" and "Check the camera" test the hardware before a batch. While sheets
   are marked, a progress bar shows how many are done, the current sheet and step, and the
   time left.
3. **Review**: check the answers flagged "Check". Correct the recognised text, change a
   verdict, or change which bubble was filled; the marks update. "Mark all again" marks a
   whole batch again, for example after installing a newly trained model.
4. **Results**: class table and CSV download.

### Student quiz

Students open **http://127.0.0.1:8022/student.html** (or an exam's "Open as student quiz"
link), write their name, answer, and press Submit. They see their score, the correct option for
each multiple-choice question, and the model answer for each written one. Their marks appear on
the Review and Results tabs under the batch "Online answers".

The server only accepts connections from this laptop (`HOST = "127.0.0.1"` in
`pc/settings.py`). To let students use their own devices, set `HOST = "0.0.0.0"` and give them
the laptop's address. There is no login, so do this only on a trusted classroom network: anyone
who can reach the server can also open the teacher pages.

Multi-page exams: scan each student's pages in order (page 1 first). Page 1 starts a new student.

## The included model

`model/prj022_model` is `cross-encoder/nli-distilroberta-base` fine-tuned for 2 epochs on
SciEntsBank and Beetle (SemEval-2013 Task 7) plus a small set of biology answer pairs
(9,015 training pairs). Results on answers never seen in training:

| Test set | Pairs | Accuracy | Macro F1 |
|---|---|---|---|
| SciEntsBank, unseen questions | 733 | 71.9% | 0.636 |
| SciEntsBank, unseen science topics | 4,562 | 67.4% | 0.626 |
| Biology check | 12 | 75.0% | 0.739 |

It is weakest on "contradicts", and still misses answers that use the right words in the wrong
roles, so the website flags uncertain answers for the teacher. Full per-label results are in
`model/prj022_model/test_results.txt`; the report source is `docs/report.html`.

## Train the classifier (Google Colab)

1. Open https://colab.research.google.com, **File > Upload notebook**, choose
   `training/train_classifier.ipynb`.
2. **Runtime > Change runtime type > T4 GPU**, then **Runtime > Run all**.
3. Put the downloaded `prj022_model.zip` into the `model` folder and restart the server.

The same notebook runs on Kaggle (Accelerator: GPU, Internet: on).

Until then the site uses a general-purpose entailment model. Verdicts you correct on the
Review tab are saved in `data/corrections.csv`; to train on them, copy those rows into
`BIOLOGY_TRAIN` in the notebook (S / C / N).

## Tests

The real Pico firmware can be tested on the PC: `tests/pico_emulator.py` runs `pico/main.py`
with simulated motors, IR sensors and paper.

```
.venv\Scripts\python.exe tests\test_pico_protocol.py   # every Pico command, jams and recovery
.venv\Scripts\python.exe tests\test_scan_flow.py       # a whole batch in "Scanner" mode
```

## Where things are (plain files, no database)

| Path | What |
|---|---|
| `data/exams/*.json` | one file per exam |
| `scans/<batch>/` | sheet photos, `manifest.csv`, `results.json` (text, verdicts, marks) |
| `data/corrections.csv` | verdicts the teacher corrected |
| `model/` | the fine-tuned classifier |
| `pc/settings.py` | port, model names, review threshold |
| `pc/scanner.py`, `pico/` | the original scanner program and Pico firmware, unchanged |
| `tests/` | Pico firmware emulator and tests |
| `docs/SYSTEM_SUMMARY.md` | models, accuracy and response time |
