#!/usr/bin/env python3
"""Regenerates voice-start.wav and voice-stop.wav (original soft thumps, stdlib only).

Run from this folder: python3 generate.py
Each cue is one short low thump (a decaying ~85-90 Hz sine with a faint overtone so small
speakers still reproduce it). Start eases in over ~12 ms; stop hits instantly, so the two
are told apart by their onset rather than by pitch.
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


def write(path: str, samples: list[float]) -> None:
    peak = max(abs(s) for s in samples)
    with wave.open(path, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(RATE)
        w.writeframes(b"".join(struct.pack("<h", int(s / peak * PEAK * 32767)) for s in samples))


write("voice-start.wav", thump(85.0, 0.012))
write("voice-stop.wav", thump(90.0, 0.002))
