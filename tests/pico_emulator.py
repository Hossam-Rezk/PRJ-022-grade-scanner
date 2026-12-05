"""Runs the real Pico firmware (pico/main.py) on the PC, with simulated
motors, IR sensors and paper, so the PC <-> Pico protocol can be tested
without hardware.

    from pico_emulator import Emulator
    emu = Emulator(sheets=3)
    link = emu.picolink()          # a scanner.PicoLink talking to the firmware
    link.send("FEED")              # -> "OK FEED sheet ready under the camera"

The paper path model (millimetres from the tray front):
    IR1 at 5, IR2 at 200, IR3 at 230, IR4 at 330. A sheet is 297 mm long.
"""
import builtins
import importlib
import os
import sys
import types

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)

SENSOR_MM = (5.0, 200.0, 230.0, 330.0)
SHEET_MM = 297.0


class Paper:
    """The sheets: one may be moving through the path, the rest wait in the tray."""

    def __init__(self, sheets):
        self.waiting = sheets
        self.lead = None              # leading edge of the moving sheet, mm
        self.jam_at = None            # set to a position to simulate a jam

    def start_if_needed(self):
        if self.lead is None and self.waiting > 0:
            self.waiting -= 1
            self.lead = 10.0          # top sheet's edge sits just past IR1

    def advance(self, mm):
        self.start_if_needed()
        if self.lead is None:
            return
        if self.jam_at is not None and self.lead >= self.jam_at:
            return
        self.lead += mm
        if self.lead - SHEET_MM > SENSOR_MM[3] + 30:      # fully out of the machine
            self.lead = None

    def sees(self, i):
        x = SENSOR_MM[i]
        if i == 0 and self.lead is None:
            return self.waiting > 0
        if self.lead is None:
            return False
        return self.lead - SHEET_MM <= x <= self.lead


class Clock:
    """Virtual microsecond clock: busy-wait loops finish instantly."""

    def __init__(self):
        self.us = 0

    def ticks_us(self):
        self.us += 20
        return self.us

    def ticks_ms(self):
        return self.us // 1000

    @staticmethod
    def ticks_diff(a, b):
        return a - b

    @staticmethod
    def ticks_add(a, b):
        return a + b

    def sleep_us(self, n):
        self.us += n

    def sleep_ms(self, n):
        self.us += n * 1000


class Emulator:
    def __init__(self, sheets=3):
        self.paper = Paper(sheets)
        self.clock = Clock()
        self.pins = {}
        self.steps = 0
        self._install_fakes()
        sys.path.insert(0, os.path.join(ROOT, "pico"))
        builtins._TEST_MODE = True
        for name in ("main", "config"):
            sys.modules.pop(name, None)
        self.fw = importlib.import_module("main")
        self.config = sys.modules["config"]
        self.mm_per_step = 1.0 / self.fw.STEPS_PER_MM

    # ------------------------------------------------------------ fakes
    def _install_fakes(self):
        emu = self

        class Pin:
            OUT, IN, PULL_UP = 1, 0, 2

            def __init__(self, num, mode=None, pull=None, value=None):
                self.num, self.v = num, value or 0
                emu.pins[num] = self

            def value(self, v=None):
                if v is None:
                    return emu.read_pin(self.num, self.v)
                self.v = v

            def on(self):
                self.v = 1
                emu.step_pulse(self.num)

            def off(self):
                self.v = 0

        class PWM:
            def __init__(self, pin):
                pass

            def freq(self, f):
                pass

            def duty_u16(self, d):
                pass

        machine = types.ModuleType("machine")
        machine.Pin, machine.PWM = Pin, PWM
        sys.modules["machine"] = machine

        class Poll:
            def register(self, *a):
                pass

            def poll(self, timeout=0):
                return []

        select = types.ModuleType("select")
        select.poll, select.POLLIN = Poll, 1
        sys.modules["select"] = select

        import time
        for name in ("ticks_us", "ticks_ms", "ticks_diff", "ticks_add", "sleep_us", "sleep_ms"):
            setattr(time, name, getattr(self.clock, name))

    def read_pin(self, num, stored):
        c = sys.modules.get("config")
        if c is not None:
            irs = (c.IR1_PIN, c.IR2_PIN, c.IR3_PIN, c.IR4_PIN)
            if num in irs:
                seen = self.paper.sees(irs.index(num))
                return (0 if seen else 1) if c.IR_ACTIVE_LOW else (1 if seen else 0)
        return stored

    def step_pulse(self, num):
        c = self.config if hasattr(self, "config") else sys.modules["config"]
        if num != c.M1_STEP_PIN and num != c.M2_STEP_PIN:
            return
        en1 = self.pins[c.M1_EN_PIN].v == 0
        if num == c.M2_STEP_PIN and en1:
            return                   # both motors pulse together: count each step once
        enabled = en1 if num == c.M1_STEP_PIN else self.pins[c.M2_EN_PIN].v == 0
        if not enabled:
            return
        dir_pin = c.M1_DIR_PIN if num == c.M1_STEP_PIN else c.M2_DIR_PIN
        reverse = c.M1_REVERSE if num == c.M1_STEP_PIN else c.M2_REVERSE
        forward = (self.pins[dir_pin].v ^ (1 if reverse else 0)) == 0
        self.steps += 1
        self.paper.advance(self.mm_per_step if forward else -self.mm_per_step)

    # ------------------------------------------------------------ PC side
    def handle(self, line):
        return self.fw.handle(line)

    def picolink(self):
        """A real scanner.PicoLink whose serial port is this emulator."""
        sys.path.insert(0, os.path.join(ROOT, "pc"))
        import scanner
        link = scanner.PicoLink.__new__(scanner.PicoLink)
        link.ser = FakeSerial(self)
        link.port = "EMULATOR"
        link.events = []
        link.serial_mod = None
        link.version = link.send("PING")
        return link


class FakeSerial:
    """Byte-level stand-in for the USB serial port."""

    def __init__(self, emu):
        self.emu = emu
        self.inbox = b""
        self.outbox = []

    def write(self, data):
        self.inbox += data
        while b"\n" in self.inbox:
            line, self.inbox = self.inbox.split(b"\n", 1)
            reply = self.emu.handle(line.decode().strip())
            if reply:
                self.outbox.append((reply + "\r\n").encode())
        return len(data)

    def readline(self):
        return self.outbox.pop(0) if self.outbox else b""

    def reset_input_buffer(self):
        self.outbox = []

    def close(self):
        pass
