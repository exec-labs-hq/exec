#!/usr/bin/env python3
"""Optional local ASR of captured output; needs faster-whisper and a predownloaded model.

No audio is uploaded. No implicit model download. This checks recognized content,
not whether every sound is smooth. Use together with waveform evidence and listening.
"""
import argparse
import json
from pathlib import Path
import re


def occurrences(text, phrase):
    words = re.findall(r"[a-z0-9]+", text.lower())
    expected = re.findall(r"[a-z0-9]+", phrase.lower())
    return sum(words[i:i + len(expected)] == expected
               for i in range(len(words) - len(expected) + 1)) if expected else 0


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("wav", type=Path)
    parser.add_argument("--model", type=Path, required=True)
    parser.add_argument("--expected", default="The blue bicycle is beside the garden gate")
    parser.add_argument("--occurrences", type=int, default=1, choices=range(1, 4))
    args = parser.parse_args()
    from voice_audio_analysis import read_wav
    read_wav(str(args.wav))  # Same bounded PCM16 input contract as the waveform diagnostics.
    if not (args.model / "model.bin").is_file():
        parser.error("Select an existing local CTranslate2 Whisper model directory.")
    from faster_whisper import WhisperModel
    model = WhisperModel(str(args.model), device="cpu", compute_type="int8", cpu_threads=2,
                         local_files_only=True)
    segments, _ = model.transcribe(str(args.wav), language="en", beam_size=5,
                                   condition_on_previous_text=False)
    rows = [{"start": s.start, "end": s.end, "text": s.text} for s in segments]
    text = " ".join(s["text"] for s in rows)
    count = occurrences(text, args.expected)
    report = {"transcript": text, "segments": rows, "expected": args.expected,
              "expected_occurrences": count, "required_occurrences": args.occurrences,
              "content_check_passed": count == args.occurrences,
              "subjective_quality_passed": False, "audio_uploaded": False}
    print(json.dumps(report, indent=2))
    return 0 if count == args.occurrences else 2


if __name__ == "__main__":
    raise SystemExit(main())
