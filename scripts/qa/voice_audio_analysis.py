#!/usr/bin/env python3
"""Bounded offline diagnostics for a recorded voice-reply WAV (PCM16 mono/stereo).

Stdlib only. No network, models, or transcripts. Output is evidence for a human
reviewer: repeated-waveform candidates are NOT a conclusive speech-stutter
verdict, and silence gaps do not by themselves imply a stutter.

Exit codes: 0 analyzed, 2 invalid/empty/silent/truncated/unsupported input.
"""
import argparse
import array
import cmath
import json
import math
import sys
import wave

SCHEMA = "exec.voice_audio_analysis.v1"
MAX_SECONDS = 60.0
MAX_RATE = 96000
FRAME_MS = 10
VOICED_DBFS = -50.0  # frame RMS at/above this is "voiced"
LOUD_DBFS = -30.0
MIN_GAP_MS = 100
MIN_REPEAT_MS = 200
ANALYSIS_RATE = 2000  # approx rate of the decimated repeat-search signal
BLOCK_MS = 20
BLOCK_CORR = 0.9
EXACT_CORR = 0.99
MAX_LAG_PEAKS = 12
MIN_PEAK_NCC = 0.05  # low: a short repeat in long audio dilutes whole-signal correlation
MAX_CANDIDATES = 10
MAX_GAPS = 100
FULL_SCALE = 32768.0


class InvalidAudio(Exception):
    pass


def db(x):
    return round(20 * math.log10(x / FULL_SCALE), 2) if x > 0 else None


def read_wav(path):
    try:
        w = wave.open(path, "rb")
    except (wave.Error, EOFError, OSError) as e:
        raise InvalidAudio(f"unreadable or unsupported WAV: {e}")
    with w:
        ch, width, rate, n = w.getnchannels(), w.getsampwidth(), w.getframerate(), w.getnframes()
        if width != 2 or ch not in (1, 2):
            raise InvalidAudio(f"unsupported format: need PCM16 mono/stereo, got {width * 8}-bit {ch}ch")
        if rate <= 0 or rate > MAX_RATE:
            raise InvalidAudio(f"unsupported sample rate {rate} (max {MAX_RATE})")
        if n == 0:
            raise InvalidAudio("empty audio: zero frames")
        if n / rate > MAX_SECONDS:
            raise InvalidAudio(f"audio longer than {MAX_SECONDS:.0f}s bound")
        try:
            raw = w.readframes(n)
        except (wave.Error, EOFError) as e:
            raise InvalidAudio(f"truncated WAV: {e}")
    if len(raw) < n * ch * 2:
        raise InvalidAudio("truncated WAV: data chunk shorter than header declares")
    s = array.array("h")
    s.frombytes(raw)
    if sys.byteorder == "big":
        s.byteswap()
    if ch == 2:
        s = array.array("h", [(a + b) // 2 for a, b in zip(s[0::2], s[1::2])])
    return s, rate, ch


def frame_rms(s, rate):
    fl = max(1, rate * FRAME_MS // 1000)
    out = []
    for i in range(0, len(s) - fl + 1, fl):
        seg = s[i:i + fl]
        out.append(math.sqrt(sum(v * v for v in seg) / fl))
    return out, fl


def level_stats(s, rate):
    peak = max(max(s), -min(s))
    total = math.sqrt(sum(v * v for v in s) / len(s))
    clipped = sum(1 for v in s if v >= 32767 or v <= -32768)
    rms, fl = frame_rms(s, rate)
    vt = FULL_SCALE * 10 ** (VOICED_DBFS / 20)
    lt = FULL_SCALE * 10 ** (LOUD_DBFS / 20)
    voiced = [r >= vt for r in rms]
    fs = FRAME_MS / 1000
    return {
        "peak_dbfs": db(peak), "rms_dbfs": db(total),
        "clipping_fraction": round(clipped / len(s), 6),
        "voiced_duration_s": round(sum(voiced) * fs, 3),
        "loud_duration_s": round(sum(1 for r in rms if r >= lt) * fs, 3),
    }, voiced


def internal_gaps(voiced):
    """Unvoiced runs strictly between first and last voiced frame."""
    if not any(voiced):
        return []
    first = voiced.index(True)
    last = len(voiced) - 1 - voiced[::-1].index(True)
    gaps, i = [], first
    while i <= last:
        if voiced[i]:
            i += 1
            continue
        j = i
        while not voiced[j]:
            j += 1
        if (j - i) * FRAME_MS >= MIN_GAP_MS:
            gaps.append({"start_s": round(i * FRAME_MS / 1000, 3),
                         "end_s": round(j * FRAME_MS / 1000, 3),
                         "duration_s": round((j - i) * FRAME_MS / 1000, 3)})
        i = j
    return gaps


def fft(a, inv=False):
    n = len(a)
    j = 0
    for i in range(1, n):
        bit = n >> 1
        while j & bit:
            j ^= bit
            bit >>= 1
        j ^= bit
        if i < j:
            a[i], a[j] = a[j], a[i]
    length = 2
    sign = 1 if inv else -1
    while length <= n:
        half = length // 2
        tw = [cmath.exp(sign * 2j * math.pi * k / length) for k in range(half)]
        for i in range(0, n, length):
            for k in range(half):
                u, v = a[i + k], a[i + k + half] * tw[k]
                a[i + k], a[i + k + half] = u + v, u - v
        length <<= 1


def decimate(s, rate):
    f = max(1, rate // ANALYSIS_RATE)
    x = [sum(s[i:i + f]) / f for i in range(0, len(s) - f + 1, f)]
    return x, f, rate / f


def lag_peaks(x, min_lag):
    n = len(x)
    size = 1
    while size < 2 * n:
        size <<= 1
    a = [complex(v) for v in x] + [0j] * (size - n)
    fft(a)
    a = [v.real ** 2 + v.imag ** 2 for v in a]
    fft(a, inv=True)
    pre = [0.0]
    for v in x:
        pre.append(pre[-1] + v * v)
    ncc = {}
    for d in range(min_lag, n - min_lag + 1):
        e1, e2 = pre[n - d] - pre[0], pre[n] - pre[d]
        if e1 > 0 and e2 > 0:
            ncc[d] = a[d].real / size / math.sqrt(e1 * e2)
    peaks = [d for d in ncc if ncc[d] >= MIN_PEAK_NCC and ncc[d] >= ncc.get(d - 1, -9) and ncc[d] >= ncc.get(d + 1, -9)]
    peaks.sort(key=lambda d: -ncc[d])
    chosen = []
    for d in peaks:
        if all(abs(d - c) > min_lag // 2 for c in chosen):
            chosen.append(d)
        if len(chosen) >= MAX_LAG_PEAKS:
            break
    return chosen, ncc


def near(ncc, lag, floor):
    return any(ncc.get(lag + o, -1) >= floor for o in range(-2, 3))


def match_runs(x, d, rate):
    b = max(2, int(rate * BLOCK_MS / 1000))
    vt = (FULL_SCALE * 10 ** (VOICED_DBFS / 20)) ** 2
    need = MIN_REPEAT_MS // BLOCK_MS
    runs, cur = [], []
    for i in range(0, len(x) - d - b + 1, b):
        u, v = x[i:i + b], x[i + d:i + d + b]
        eu, ev = sum(t * t for t in u), sum(t * t for t in v)
        c = 0.0
        if eu / b >= vt and ev / b >= vt:
            c = sum(p * q for p, q in zip(u, v)) / math.sqrt(eu * ev)
        if c >= BLOCK_CORR:
            cur.append((i, c))
        else:
            if len(cur) >= need:
                runs.append(cur)
            cur = []
    if len(cur) >= need:
        runs.append(cur)
    return runs, b


def repeat_candidates(s, rate):
    x, _, r2 = decimate(s, rate)
    min_lag = int(r2 * MIN_REPEAT_MS / 1000)
    if len(x) < 2 * min_lag + 1:
        return []
    peaks, ncc = lag_peaks(x, min_lag)
    out = []
    for d in peaks:
        runs, b = match_runs(x, d, r2)
        periodic = any(near(ncc, round(d * m), 0.8 * ncc[d]) for m in (2, 3, 1 / 2, 1 / 3, 1 / 4))
        for run in runs:
            mean = sum(c for _, c in run) / len(run)
            st = run[0][0] / r2
            out.append({
                "first_start_s": round(st, 3),
                "second_start_s": round(st + d / r2, 3),
                "duration_s": round(len(run) * b / r2, 3),
                "separation_s": round(d / r2, 3),
                "mean_correlation": round(mean, 4),
                "match": "exact_like" if mean >= EXACT_CORR else "near",
                "periodic_signal_likely": bool(periodic),
                "conclusive": False,
                "note": "Candidate only. Periodic or sustained tones and legitimate speech "
                        "repetition also match; not a speech-stutter verdict.",
            })
    out.sort(key=lambda c: (c["periodic_signal_likely"], -c["duration_s"]))
    return out[:MAX_CANDIDATES]


def analyze(path):
    s, rate, ch = read_wav(path)
    stats, voiced = level_stats(s, rate)
    if not any(voiced):
        raise InvalidAudio(f"silent audio: no frame at or above {VOICED_DBFS} dBFS")
    gaps = internal_gaps(voiced)
    cands = repeat_candidates(s, rate)
    return {
        "schema": SCHEMA, "ok": True, "file": path,
        "duration_s": round(len(s) / rate, 3), "sample_rate": rate, "channels": ch,
        **stats,
        "thresholds": {"voiced_dbfs": VOICED_DBFS, "loud_dbfs": LOUD_DBFS,
                       "frame_ms": FRAME_MS, "min_gap_ms": MIN_GAP_MS,
                       "min_repeat_ms": MIN_REPEAT_MS},
        "internal_silence": {"count": len(gaps), "intervals": gaps[:MAX_GAPS],
                             "note": "Unvoiced runs between first and last voiced frame only; "
                                     "leading/trailing silence excluded. Pauses do not imply stutter."},
        "repeat_candidates": {"count": len(cands), "items": cands, "conclusive": False,
                              "verdict": "none - candidates are diagnostic evidence, not a stutter verdict"},
    }


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    p.add_argument("wav")
    path = p.parse_args(argv).wav
    try:
        result = analyze(path)
    except InvalidAudio as e:
        print(json.dumps({"schema": SCHEMA, "ok": False, "file": path, "error": str(e)}))
        return 2
    print(json.dumps(result, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
