"""Runs a whole scanning batch the way the website does in "Scanner" mode, but
with the Pico firmware emulator instead of the Pico and simulated photos
instead of the webcam. Checks that every sheet is fed, photographed, ejected,
measured and queued for marking.
Run:  .venv\\Scripts\\python.exe tests\\test_scan_flow.py"""
import csv
import os
import sys
import tempfile
import time
from pathlib import Path

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(os.path.dirname(HERE), "pc"))

from pico_emulator import Emulator  # noqa: E402
import settings as S                 # noqa: E402

S.SCANS = Path(tempfile.mkdtemp(prefix="prj022-scan-test-"))
import scanjob                       # noqa: E402
import scanner                       # noqa: E402
import storage                       # noqa: E402

exam = storage.load_exam("demo-biology")
camera = scanjob.SimCamera(exam)
emulator = Emulator(sheets=len(camera.frames))
scanner.open_hardware = lambda simulate: (emulator.picolink(), camera)

job = scanjob.ScanJob()
batch = job.start(exam, "flow test", simulate=False)
while job.busy():
    time.sleep(0.1)
snap = job.snapshot()
print("\n".join(snap["log"]))

failures = []
rows = list(csv.DictReader(open(storage.batch_dir(batch) / "manifest.csv")))
results = storage.load_results(batch)


def check(name, ok, detail=""):
    print(("PASS  " if ok else "FAIL  ") + name + ("" if ok else "   " + str(detail)))
    if not ok:
        failures.append(name)


check("scan finished without a problem", snap["state"] == "finished", snap["message"])
check("all %d sheets scanned" % len(camera.frames), len(rows) == len(camera.frames), len(rows))
check("every photo saved", all((storage.batch_dir(batch) / r["file"]).exists() for r in rows))
check("every sheet measured about 297 mm", all(abs(float(r["length_mm"]) - 297) < 3 for r in rows),
      [r["length_mm"] for r in rows])
check("every sheet queued for marking", len(results["sheets"]) == len(rows))
check("tray empty at the end", not emulator.paper.sees(0) and emulator.paper.lead is None)
print()
print("All checks passed." if not failures else "%d check(s) failed." % len(failures))
sys.exit(1 if failures else 0)
