import json
import math
import os
import random
import struct
import subprocess
import sys
import tempfile
import unittest
import wave

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import voice_audio_analysis as va  # noqa: E402

RATE = 48000


def speechlike(seconds, seed):
    """Harmonic bursts with random pitch and envelope; not periodic over long spans."""
    rnd = random.Random(seed)
    out = []
    while len(out) < seconds * RATE:
        f0, n = rnd.uniform(120, 260), int(rnd.uniform(0.08, 0.2) * RATE)
        for i in range(n):
            env = math.sin(math.pi * i / n)
            out.append(env * sum(math.sin(2 * math.pi * f0 * k * i / RATE) / k for k in (1, 2, 3)) * 6000)
    return out[:int(seconds * RATE)]


def write(path, samples, channels=1, rate=RATE):
    with wave.open(path, "wb") as w:
        w.setnchannels(channels)
        w.setsampwidth(2)
        w.setframerate(rate)
        data = [int(max(-32768, min(32767, v))) for v in samples]
        if channels == 2:
            data = [v for v in data for _ in (0, 1)]
        w.writeframes(struct.pack(f"<{len(data)}h", *data))


class AnalyzerTests(unittest.TestCase):
    def setUp(self):
        self.d = tempfile.TemporaryDirectory()
        self.addCleanup(self.d.cleanup)

    def p(self, name):
        return os.path.join(self.d.name, name)

    def put(self, name, data):
        with open(self.p(name), "wb") as f:
            f.write(data)

    def run_cli(self, path):
        r = subprocess.run([sys.executable, os.path.join(HERE, "voice_audio_analysis.py"), path],
                           capture_output=True, text=True)
        return r.returncode, json.loads(r.stdout)

    def test_silent_and_invalid_fail(self):
        write(self.p("silent.wav"), [0] * RATE)
        write(self.p("quiet.wav"), [1, -1] * RATE)
        with wave.open(self.p("empty.wav"), "wb") as w:
            w.setnchannels(1); w.setsampwidth(2); w.setframerate(RATE)
        with wave.open(self.p("w8.wav"), "wb") as w:
            w.setnchannels(1); w.setsampwidth(1); w.setframerate(RATE); w.writeframes(b"\x80" * 100)
        write(self.p("good.wav"), speechlike(1, 1))
        with open(self.p("good.wav"), "rb") as f:
            raw = f.read()
        self.put("trunc.wav", raw[:len(raw) // 2])
        self.put("junk.wav", b"not a wav")
        for name in ("silent", "quiet", "empty", "w8", "trunc", "junk", "missing"):
            code, out = self.run_cli(self.p(name + ".wav"))
            self.assertEqual(code, 2, name)
            self.assertFalse(out["ok"], name)

    def test_valid_voiced_stereo_metrics(self):
        write(self.p("v.wav"), speechlike(2, 2), channels=2)
        code, out = self.run_cli(self.p("v.wav"))
        self.assertEqual(code, 0)
        self.assertEqual((out["channels"], out["sample_rate"]), (2, RATE))
        self.assertAlmostEqual(out["duration_s"], 2.0, places=2)
        self.assertLess(out["peak_dbfs"], 0)
        self.assertEqual(out["clipping_fraction"], 0)
        self.assertGreater(out["voiced_duration_s"], 1.0)
        self.assertFalse(out["repeat_candidates"]["conclusive"])

    def test_inserted_duplicate_fragment_found(self):
        base = speechlike(4, 3)
        frag = base[RATE:RATE + int(0.6 * RATE)]
        at = 2 * RATE + 1234
        mixed = base[:at] + frag + base[at:]
        write(self.p("dup.wav"), mixed)
        res = va.analyze(self.p("dup.wav"))
        hits = [c for c in res["repeat_candidates"]["items"]
                if abs(c["first_start_s"] - 1.0) < 0.15 and abs(c["second_start_s"] - at / RATE) < 0.05]
        self.assertTrue(hits, res["repeat_candidates"])
        self.assertGreaterEqual(hits[0]["duration_s"], 0.2)
        self.assertFalse(hits[0]["conclusive"])
        self.assertFalse(hits[0]["periodic_signal_likely"])

    def test_leading_trailing_silence_excluded(self):
        v = speechlike(1, 4)
        write(self.p("s.wav"), [0] * RATE + v + [0] * (2 * RATE))
        res = va.analyze(self.p("s.wav"))
        self.assertEqual(res["internal_silence"]["count"], 0)
        write(self.p("g.wav"), [0] * RATE + v + [0] * (RATE // 2) + v + [0] * RATE)
        iv = va.analyze(self.p("g.wav"))["internal_silence"]["intervals"]
        self.assertEqual(len(iv), 1)
        self.assertAlmostEqual(iv[0]["duration_s"], 0.5, delta=0.1)
        self.assertGreater(iv[0]["start_s"], 1.9)

    def test_periodic_tone_not_conclusive_stutter(self):
        tone = [8000 * math.sin(2 * math.pi * 200 * i / RATE) for i in range(3 * RATE)]
        write(self.p("t.wav"), tone)
        res = va.analyze(self.p("t.wav"))
        self.assertFalse(res["repeat_candidates"]["conclusive"])
        for c in res["repeat_candidates"]["items"]:
            self.assertTrue(c["periodic_signal_likely"])
            self.assertFalse(c["conclusive"])


if __name__ == "__main__":
    unittest.main()
