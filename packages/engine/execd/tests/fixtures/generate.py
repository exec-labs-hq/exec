# Golden-asset generator for exec-audiod Phase 5 perception tests (see README.md
# here for how to run it). Writes:
#   test/fixtures/speech_burst.wav  (synthetic voice burst -> fallback turn_end)
#   test/fixtures/turn_question.wav (say sentence -> fallback turn_end)
#   test/fixtures/tone_bursts.wav   (tones + noise -> no events at all)
# Prints VAD run structure used to set test bands.
# Requires pipecat-ai (`uv run --with pipecat-ai python ...`) and macOS `say`
# for turn_question.
import os
import subprocess
import tempfile
import wave

import numpy as np
import importlib.resources as impresources
from pipecat.audio.vad.silero import SileroOnnxModel

ROOT = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
SCRATCH = tempfile.mkdtemp(prefix="exec-fixture-gen-")
SR = 16000
silero_path = str(impresources.files("pipecat.audio.vad.data").joinpath("silero_vad.onnx"))


def resonate(x, fc, bw, gain):
    r = np.exp(-np.pi * bw / SR)
    cth = 2 * r * np.cos(2 * np.pi * fc / SR)
    a = (1 - r * r) * gain
    y = np.zeros_like(x)
    y1 = y2 = 0.0
    for i in range(len(x)):
        y0 = a * x[i] + cth * y1 - r * r * y2
        y[i] = y0
        y2, y1 = y1, y0
    return y


def syllable_voice(dur, f0=120.0, seed=11):
    rng = np.random.default_rng(seed)
    vowels = [(730, 1090), (270, 2290), (300, 870), (530, 1840), (660, 1720)]
    n = int(dur * SR)
    t = np.arange(n) / SR
    syl_len = 0.16
    n_syl = int(np.ceil(dur / syl_len))
    f0_targets = f0 * (1 + rng.uniform(-0.18, 0.25, n_syl))
    f0t = np.interp(t, np.arange(n_syl) * syl_len, f0_targets) * (
        1 + 0.02 * np.sin(2 * np.pi * 5.5 * t)
    )
    phase = 2 * np.pi * np.cumsum(f0t) / SR
    src = np.zeros(n)
    for k in range(1, 40):
        src += np.sin(k * phase) / k
    src += rng.standard_normal(n) * 0.02
    y = np.zeros(n)
    for s in range(n_syl):
        a, b = s * syl_len, min((s + 1) * syl_len, dur)
        i0, i1 = int(a * SR), int(b * SR)
        if i1 <= i0:
            continue
        v = vowels[s % len(vowels)]
        seg = resonate(src[i0:i1], v[0], 110, 1.0) + resonate(src[i0:i1], v[1], 170, 0.6)
        e = np.linspace(0, 1, i1 - i0)
        env = np.minimum(1.0, e * 12) * (1.0 - 0.35 * e)
        y[i0:i1] = seg * env
    ramp = np.minimum(1.0, np.minimum(t / 0.02, (dur - t) / 0.05))
    y *= ramp
    return (y / np.max(np.abs(y)) * 0.55).astype(np.float32)


def tone(dur, freq, amp):
    t = np.arange(int(dur * SR)) / SR
    return (np.sin(2 * np.pi * freq * t) * amp).astype(np.float32)


def noise(dur, amp, seed):
    rng = np.random.default_rng(seed)
    return (rng.standard_normal(int(dur * SR)) * amp).astype(np.float32)


def write_wav(path, x):
    pcm = np.clip(np.asarray(x) * 32767.0, -32767, 32767).astype(np.int16)
    with wave.open(path, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(pcm.tobytes())
    print(f"wrote {path} ({len(pcm) / SR:.2f}s)")
    return pcm


def vad_runs(pcm, thr=0.7):
    m = SileroOnnxModel(silero_path)
    x = pcm.astype(np.float32) / 32768.0
    confs = np.array(
        [
            float(np.asarray(m(x[i : i + 512], SR)).reshape(-1)[0])
            for i in range(0, len(x) - 512 + 1, 512)
        ]
    )
    above = confs >= thr
    runs, i = [], 0
    while i < len(above):
        j = i
        while j < len(above) and above[j] == above[i]:
            j += 1
        runs.append(("VOICE" if above[i] else "quiet", i, j - i))
        i = j
    return confs, runs


# 1. speech_burst: 1.0 floor | 0.8 synthetic voice | 4.2 floor  (6.0 s)
burst = np.concatenate([noise(1.0, 0.002, 1), syllable_voice(0.8), noise(4.2, 0.002, 2)])
pcm = write_wav(f"{ROOT}/test/fixtures/speech_burst.wav", burst)
confs, runs = vad_runs(pcm)
print("  runs:", runs)

# 2. turn_question: 1.0 floor | say sentence | 4.0 floor
say_out = f"{SCRATCH}/say_q.wav"
subprocess.run(
    [
        "say", "-v", "Samantha", "--data-format=LEI16@16000", "--file-format=WAVE",
        "-o", say_out, "Please list all files in the current directory.",
    ],
    check=True,
)
with wave.open(say_out) as w:
    speech = np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16).astype(np.float32) / 32768.0
# trim leading/trailing silence emitted by the synthesizer so timings are tight
nz = np.where(np.abs(speech) > 0.005)[0]
speech = speech[max(0, nz[0] - 800) : nz[-1] + 800]
q = np.concatenate([noise(1.0, 0.002, 6), speech, noise(4.0, 0.002, 7)])
pcm = write_wav(f"{ROOT}/test/fixtures/turn_question.wav", q)
confs, runs = vad_runs(pcm)
print("  runs:", runs)
speech_end_s = 1.0 + len(speech) / SR
print(f"  speech spans 1.00..{speech_end_s:.2f}s")

# 3. tone_bursts: negative fixture
tones = np.concatenate(
    [noise(0.5, 0.002, 3), tone(1.0, 1000.0, 0.5), noise(0.5, 0.002, 4),
     tone(1.0, 440.0, 0.5), noise(1.0, 0.05, 5)]
)
pcm = write_wav(f"{ROOT}/test/fixtures/tone_bursts.wav", tones)
confs, runs = vad_runs(pcm)
print("  max conf:", confs.max().round(3), "runs:", [r for r in runs if r[0] == "VOICE"])
