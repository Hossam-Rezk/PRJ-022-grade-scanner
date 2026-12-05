"""Checks the PC <-> Pico protocol against the real firmware running in the
emulator. Run:  .venv\\Scripts\\python.exe tests\\test_pico_protocol.py"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from pico_emulator import Emulator  # noqa: E402

failures = []


def check(name, condition, detail=""):
    print(("PASS  " if condition else "FAIL  ") + name + ("" if condition else "   " + detail))
    if not condition:
        failures.append(name)


emu = Emulator(sheets=2)
link = emu.picolink()
check("PING answers", "PONG" in link.version, link.version)
r = link.send("STATUS")
check("STATUS reports IDLE", r.startswith("OK STATUS state=IDLE"), r)
r = link.send("SENSORS")
check("SENSORS sees paper in the tray", r == "OK SENSORS 1 0 0 0", r)

for n in (1, 2):
    r = link.send("FEED", timeout=30)
    check("sheet %d: FEED stops under the camera" % n, r == "OK FEED sheet ready under the camera", r)
    check("sheet %d: IR3 sees the sheet while held" % n, emu.paper.sees(2))
    r = link.send("EJECT", timeout=30)
    ok = r.startswith("OK EJECT length_mm=")
    length = float(r.split("=")[1]) if ok else 0
    check("sheet %d: EJECT measures about 297 mm" % n, ok and abs(length - 297) < 3, r)

r = link.send("FEED")
check("empty tray gives NO_PAPER", r.startswith("ERR NO_PAPER"), r)
r = link.send("EJECT")
check("EJECT with nothing inside gives NO_SHEET", r.startswith("ERR NO_SHEET"), r)

# a jam: the sheet stops moving before IR2
emu2 = Emulator(sheets=1)
emu2.paper.jam_at = 100
link2 = emu2.picolink()
r = link2.send("FEED", timeout=30)
check("jam before IR2 is reported", r.startswith("ERR JAM"), r)
r = link2.send("FEED")
check("after a jam FEED asks for RESET", r.startswith("ERR NEEDS_RESET"), r)
r = link2.send("RESET")
check("RESET clears the error", r == "OK RESET", r)

for cmd, want in (("LED green", "OK LED green"), ("BEEP 2", "OK BEEP 2"), ("MOTORS OFF", "OK MOTORS off"),
                  ("JOG 1 10", "OK JOG 1 10.0 mm"), ("NONSENSE", "ERR BAD_COMMAND")):
    r = link2.send(cmd)
    check("%s -> %s" % (cmd, want), r.startswith(want), r)

print()
print("All checks passed." if not failures else "%d check(s) failed." % len(failures))
sys.exit(1 if failures else 0)
