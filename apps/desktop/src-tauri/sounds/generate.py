#!/usr/bin/env python3
"""Regenerates the voice cues (original sounds, stdlib only).

Run from this folder: python3 generate.py
Each cue is one short low thump (a decaying ~85-90 Hz sine with a faint overtone so small
speakers still reproduce it). Start eases in over ~12 ms; stop hits instantly, so the two
are told apart by their onset rather than by pitch.
The thinking cue only sounds on a multi-second stall: two quiet, low rising pulses (~147 -> 196 Hz)
below the speech formant band so it never clashes with a spoken reply or rings like an alert bell.
The end cue says the call was closed: two soft falling notes so it reads as "goodbye".
"""
import math
import struct
import wave

RATE = 24_000
PEAK = 0.63
SECONDS = 0.15
RELEASE_SECONDS = 0.03  # fade to exact silence so the file never ends on a click


def thump(freq: float, attack_seconds: float) -> list[float]:
    count = int(RATE * SECONDS)
    attack = max(1, int(RATE * attack_seconds))
    release = int(RATE * RELEASE_SECONDS)
    out = []
    for i in range(count):
        t = i / RATE
        tone = math.sin(2 * math.pi * freq * t) + 0.2 * math.sin(4 * math.pi * freq * t)
        envelope = math.exp(-t * 17) * min(1.0, i / attack) * min(1.0, (count - i) / release)
        out.append(tone * envelope)
    return out


def chime(notes: list[float], gap_seconds: float, seconds: float) -> list[float]:
    count = int(RATE * seconds)
    release = int(RATE * RELEASE_SECONDS)
    out = [0.0] * count
    for n, freq in enumerate(notes):
        start = int(RATE * gap_seconds * n)
        for i in range(count - start):
            t = i / RATE
            envelope = math.exp(-t * 22) * min(1.0, i / (RATE * 0.004))
            out[start + i] += math.sin(2 * math.pi * freq * t) * envelope
    return [s * min(1.0, (count - i) / release) for i, s in enumerate(out)]


def pulse(notes: list[float], gap_seconds: float, seconds: float) -> list[float]:
    count = int(RATE * seconds)
    release = int(RATE * RELEASE_SECONDS)
    out = [0.0] * count
    for n, freq in enumerate(notes):
        start = int(RATE * gap_seconds * n)
        for i in range(count - start):
            t = i / RATE
            tone = math.sin(2 * math.pi * freq * t) + 0.18 * math.sin(4 * math.pi * freq * t)
            envelope = math.exp(-t * 26) * min(1.0, i / (RATE * 0.008))
            out[start + i] += tone * envelope
    return [s * min(1.0, (count - i) / release) for i, s in enumerate(out)]


def write(path: str, samples: list[float], level: float = PEAK) -> None:
    peak = max(abs(s) for s in samples)
    with wave.open(path, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(RATE)
        w.writeframes(b"".join(struct.pack("<h", int(s / peak * level * 32767)) for s in samples))


write("voice-start.wav", thump(85.0, 0.012))
write("voice-stop.wav", thump(90.0, 0.002))
# Stall pulse sits in a warm low register below human speech formants at a subtle level.
write("voice-thinking.wav", pulse([146.8, 196.0], 0.085, 0.24), 0.24)
write("voice-end.wav", chime([784.0, 523.0], 0.1, 0.3), 0.25)
# Error cue: two crisp descending minor-third low-mid pulses (~220 -> 174.6 Hz) so failures
# (offline internet, API unreachable, dropped call, blocked mic) are unmistakable without looking.
write("voice-error.wav", pulse([220.0, 174.6], 0.09, 0.26), 0.42)
