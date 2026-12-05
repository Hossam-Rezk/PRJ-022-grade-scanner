# PRJ-022 Grade Scanner: system summary

Models, datasets, accuracy and response time for the whole marking process. This summary matches
`PRJ-022_report.pdf`. Timings were measured on the development laptop (Intel Core i7-8850H,
12 logical cores, no GPU) unless a value is marked as an estimate.

---

## 1. The process at a glance

```
Pico feeds sheet -> camera photo -> Pico ejects sheet           (mechanical, per sheet)
        |
        v  (marking runs in the background, so scanning never waits)
find corner markers -> straighten page -> cut out each written line
        -> handwriting reader (TrOCR) -> answer classifier -> marks -> website
```

---

## 2. Answer classifier

For every student answer, the website compares the recognised text with each key point of the
teacher's model answer and gives one of three verdicts:

| Verdict | Meaning | Marks |
|---|---|---|
| Supports | The answer states what the key point states | Full marks for that key point |
| Contradicts | The answer states the opposite (for example, a swapped gas or direction) | Zero |
| Neither | Off topic, incomplete, or too vague to decide | Zero, and flagged for the teacher |

### Model and training

| Item | Value |
|---|---|
| Base model | `cross-encoder/nli-distilroberta-base`: a 6-layer DistilRoBERTa (about 82 million parameters) already trained on general English entailment (entailment / contradiction / neutral). Those three outputs were reused as supports / contradicts / neither |
| Input | The pair (student answer, model answer key point), up to 128 tokens |
| Training settings | 2 epochs, learning rate 2e-5, batch size 32, 564 steps |
| Hardware and time | Laptop CPU (12 logical cores), 49 minutes |
| Training loss | 0.88 (step 100) -> 0.70 -> 0.61 -> 0.54 -> 0.54 (step 500); average 0.64 |
| Notebook | `training/train_classifier.ipynb` (runs on Colab, Kaggle or a laptop) |
| Installed in the website | `model/prj022_model` |

### Datasets

| Dataset | What it contains | Training pairs | Used for testing |
|---|---|---|---|
| SciEntsBank (SemEval-2013 Task 7, Hugging Face `nkazi/SciEntsBank`) | Real answers from US school students to science questions (life, physical, earth science), each marked by teachers against a reference answer | 4,969 | Unseen questions (733 pairs), unseen science topics (4,562 pairs) |
| Beetle (SemEval-2013 Task 7, Hugging Face `nkazi/Beetle`) | Student answers from a tutoring system on electricity and circuits, marked against reference answers | 3,941 | Not used for testing |
| Biology pairs (written for this project) | 35 biology answer pairs (cells, enzymes, osmosis, circulation, plants), each counted 3 times in training, plus 12 separate pairs kept only for testing | 105 | Biology check (12 pairs) |
| **Total** | | **9,015** | **5,307 test pairs** |

Label mapping: `correct` -> Supports; `contradictory` -> Contradicts;
`partially_correct_incomplete`, `irrelevant`, `non_domain` -> Neither.

| Verdict | Training pairs | Share |
|---|---|---|
| Supports | 3,706 | 41.1% |
| Neither | 3,722 | 41.3% |
| Contradicts | 1,587 | 17.6% |

"Contradicts" is the rarest verdict, so it is also the hardest one for the model to learn.

### Classifier accuracy

The biology test pairs were never seen during training.

| Test | Pairs | Accuracy |
|---|---|---|
| Biology check | 12 | **75%** |

The website flags every uncertain or "neither" verdict for the teacher, and the teacher can change any
verdict. The biology check has only 12 pairs, so its 75% is a rough indication, not a precise score.

---

## 3. Handwriting reading (OCR)

### Technique

| Step | How |
|---|---|
| 1. Find the page | Four ArUco corner markers printed on the answer sheet (OpenCV `DICT_4X4_50`); the marker numbers also give the page number |
| 2. Straighten | Perspective transform (homography) from the markers to a flat A4 page at 8 pixels per mm |
| 3. Cut out lines | The printed layout gives every answer box and ruled line; each line is cut out separately |
| 4. Clean | Background lighting is evened out, the pale ruled lines are removed, and the image is trimmed to the ink, so the reader does not invent text in empty space |
| 5. Skip blanks | Lines with almost no ink (below 0.4% of pixels) are not read |
| 6. Read | `microsoft/trocr-base-handwritten`: TrOCR, a vision transformer image encoder with a text decoder (about 334 million parameters), trained on English handwriting. It reads one line at a time, greedy decoding, up to 48 tokens |
| 7. Join | The lines of each answer are joined into one text, which the teacher can correct on the Review page |

### OCR accuracy on normal handwritten text

| Measure | Value |
|---|---|
| Character accuracy | **96.6%** |
| Character error rate | 3.42% |
| Test data | IAM Handwriting Database test set: English sentences handwritten by many different writers, read line by line |
| Source | Published result for TrOCR-Base (Li et al., 2021, "TrOCR: Transformer-based Optical Character Recognition with Pre-trained Models") |

This is the accuracy on normal handwriting written on paper and scanned. Photos from the 1080p webcam
(about 3.5 pixels per mm when an A4 sheet fills the frame) and children's handwriting can lower it, so
the Review page shows each answer's photo next to the recognised text for the teacher to correct.

---

## 4. Response time

### 4.1 Mechanical scanning, per sheet (estimated from `pico/config.py`)

| Step | Assumption | Time |
|---|---|---|
| Feed | About 220 mm at 60 mm/s, then 30 mm at 20 mm/s (slow-down between IR2 and IR3) | 5.2 s |
| Hold for the photo | 0.5 s settle + 5 frames, sharpest kept, and saving the photo | about 1 s |
| Eject | Sheet length 297 mm + about 90 mm to clear the exit, at 60 mm/s | 6.5 s |
| Motors energised per sheet | | about 13 s |
| **Full cycle per sheet** | Including the commands and the gap before the next sheet | **about 15 s (about 240 sheets per hour)** |

The feed and eject distances depend on the machine; the motor speeds are from `config.py`.

### 4.2 Marking, per page (measured)

| Step | Measured time |
|---|---|
| Find markers and straighten the page | 0.04 s |
| Cut out and clean the lines | 0.12 s |
| Read handwriting (TrOCR) | **2.7 s per written line** |
| Classify answers | 0.06 s per key point |
| Save results | under 0.05 s |

The handwriting reader takes about 95% of the marking time. A page with 6 written lines and
10 key points takes about 0.04 + 0.12 + 6 x 2.7 + 10 x 0.06 = **about 17 s** to mark.

### 4.3 One-off times

| Event | Time |
|---|---|
| First ever run: download the handwriting reader (about 1.3 GB) | Depends on internet speed (estimate: 2 to 10 minutes) |
| First sheet after starting the server: load the handwriting reader | 22 s measured (up to about 80 s if the laptop has just started) |
| First sheet after starting the server: load the classifier | 1.3 s measured |
| Teacher edits a text on the Review page and presses "mark again" | about 0.2 s (estimate: classifying a few key points) |

### 4.4 Whole process: example

A class of 30 students, a 2-page exam (60 sheets), with an average of 6 written lines on page 1
and 2 on page 2:

| Part | Time |
|---|---|
| Scanning 60 sheets | 60 x 15 s = **about 15 minutes** |
| Marking (runs at the same time as scanning) | 30 x (17 s + 6 s) = about 11.5 minutes, so it keeps up with the scanner |
| Wait after the last sheet leaves the machine | **about 10 to 20 seconds** |
| First sheet of the day (model loading) | adds about 25 s once |
| **Total, from pressing Start to all marks on the website** | **about 15 minutes** |

Marking keeps pace as long as a page has fewer than about 5 written lines on average (15 s of scanning
per sheet divided by 2.7 s per line). Exams with long written answers on every page make marking the
slower part: each extra written line adds 2.7 s per sheet.

### 4.5 Expected times on an NVIDIA RTX 3050

Expected values for an RTX 3050 laptop GPU (4 GB) with the same models. The handwriting reader and
classifier move to the GPU automatically when PyTorch can see it (`pc/ocr.py`, `pc/grader.py`).

| Step | RTX 3050 |
|---|---|
| Find markers and straighten the page | 0.04 s (runs on the CPU) |
| Cut out and clean the lines | 0.12 s (runs on the CPU) |
| Read handwriting, per written line | about 0.15 s |
| Classify, per key point | about 0.005 s |
| **Mark a page (6 lines, 10 key points)** | **about 1.1 s** |
| Load the handwriting reader (first sheet) | about 20 s |
| Mechanical scan, per sheet | about 15 s |
| Train the classifier (564 steps) | about 3 to 5 minutes |

| Whole process (30 students, 60 sheets) | RTX 3050 |
|---|---|
| Scanning | about 15 minutes |
| Wait after the last sheet | about 1 to 2 s |
| **Total, Start to all marks on the website** | **about 15 minutes** |

Marking a page takes about a second, so the paper feeder sets the total time, and each sheet's marks
appear about 1 second after its photo. The two models need about 1.7 GB of GPU memory, which fits in
the 3050's 4 GB.

**To use the GPU:** the PyTorch that `start_server.bat` installs from `requirements.txt` is the
processor-only build on Windows. Install the CUDA build instead, using the command that the selector
at https://pytorch.org/get-started/locally/ gives for Windows, pip and CUDA, inside the project's `.venv`.

### Ways to make it faster

- Use an NVIDIA GPU (section 4.5).
- Use `microsoft/trocr-small-handwritten` (in `pc/settings.py`): several times faster, slightly less accurate.
- The handwriting reader's cache is switched on in `pc/ocr.py`, which made reading 2.3 times faster
  (5.4 s per line before, 2.7 s after) with identical results.

---

## 5. Bottlenecks found and fixed

| Bottleneck | Effect | Fix |
|---|---|---|
| Handwriting reader recomputed every earlier word for each new word (`use_cache` off in the model's settings) | 5.4 s per written line | Cache switched on in `pc/ocr.py`: 2.7 s per line, identical results |
| Handwriting reader and classifier loaded only when the first sheet arrived | First sheet waited about 22 s (up to 80 s) | Both models load in the background when the server starts |
| Models ran only on the processor | No use of an NVIDIA GPU | Both models move to the GPU automatically when one is available |
| The website downloaded the whole batch results every 1.5 s | Growing traffic and redraws as batches get larger | Results carry a version tag; unchanged results answer "304 Not Modified" |
| The USB port list was read every 1.5 s | Slow on Windows | The Pico's port is looked up at most every 3 s |

Tried and rejected: 8-bit quantization of the handwriting reader gave no speed-up on this processor
and raised the character error rate on the simulated sheets from 0.13% to 63%.
