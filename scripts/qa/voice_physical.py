#!/usr/bin/env python3
"""An attended acoustic test. Start Baymax through isolated desktop QA first.

Speaks through the real default speakers, captures only exec-audiod's output,
and saves evidence. Never changes default devices, injects microphone PCM, or
declares subjective sound quality passed. Requires macOS 14.2+ and audio capture
permission. An output directory must be new. No provider credentials are read.
"""
import argparse
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time
import xml.etree.ElementTree as ET
import wave
from dataclasses import asdict

from voice_audio_analysis import InvalidAudio, analyze, read_wav
from voice_room import RoomRecording, RoomRecordingError

HERE = Path(__file__).resolve().parent
QUESTION = "Please say this sentence exactly once. The blue bicycle is beside the garden gate."


def analyze_reply(path, after_s):
    samples, rate, _ = read_wav(str(path))
    start = max(0, int(after_s * rate))
    if start >= len(samples):
        raise InvalidAudio("No audio was captured after the question.")
    samples = samples[start:]
    if sys.byteorder == "big":
        samples.byteswap()
    segment = Path(path).with_name("reply-after-question.wav")
    with segment.open("xb") as output, wave.open(output, "wb") as writer:
        writer.setnchannels(1); writer.setsampwidth(2); writer.setframerate(rate)
        writer.writeframes(samples.tobytes())
    result = analyze(str(segment))
    if result["voiced_duration_s"] < .6:
        raise InvalidAudio("Not enough reply audio after the question. A cue is insufficient.")
    return result


def run(args, **kwargs):
    return subprocess.run(args, check=True, timeout=30, **kwargs)


def engine_identity(pid):
    raw = run(["ps", "-p", str(pid), "-o", "uid=", "-o", "lstart=", "-o", "comm="],
              capture_output=True, text=True).stdout.strip()
    fields = raw.split(maxsplit=6)
    if len(fields) != 7 or int(fields[0]) != os.getuid():
        raise ValueError("The selected engine must belong to this login.")
    name = Path(fields[6]).name
    if not re.fullmatch(r"(?:exec-audiod|execd)(?:-(?:aarch64|x86_64)-apple-darwin)?", name):
        raise ValueError("Select the actual exec-audiod process, not another application.")
    return raw


def stop(child):
    if child is None or child.poll() is not None:
        return
    child.terminate()
    try:
        child.wait(timeout=3)
    except subprocess.TimeoutExpired:
        child.kill()
        child.wait(timeout=3)


def capture(pid, seconds, directory, question):
    identity = engine_identity(pid)
    helper = directory / "voice_capture"
    run(["clang", "-fobjc-arc", "-std=gnu11", "-O2", "-Wall", "-Wextra", "-Werror",
         "-mmacosx-version-min=14.2", str(HERE / "voice_capture.m"),
         "-framework", "CoreAudio", "-framework", "Foundation",
         "-Wl,-sectcreate,__TEXT,__info_plist," + str(HERE / "voice_capture.plist"), "-o", str(helper)],
        capture_output=True, text=True)
    fixture = directory / "question.aiff"
    question_file = directory / "question.txt"
    question_file.write_text(question)
    run(["/usr/bin/say", "-f", str(question_file), "-o", str(fixture)])
    info = run(["/usr/bin/afinfo", "-x", str(fixture)], capture_output=True, text=True).stdout
    duration_node = ET.fromstring(info).find(".//{*}duration")
    if duration_node is None or duration_node.text is None:
        raise ValueError("The synthesized question has no duration.")
    duration = float(duration_node.text)
    if duration + 5 > seconds:
        raise ValueError("The capture must allow at least five seconds after the question.")
    child = None
    log_path = directory / "capture.log"
    error_path = directory / "capture-error.log"
    try:
        with log_path.open("w") as log, error_path.open("w") as errors:
            child = subprocess.Popen([str(helper), str(pid), str(seconds), str(directory / "reply.wav")],
                                     stdout=log, stderr=errors)
            deadline = time.monotonic() + 8
            while True:
                first = log_path.read_text().splitlines()
                if first and json.loads(first[0]).get("recording") is True:
                    break
                if child.poll() is not None or time.monotonic() > deadline:
                    raise ValueError("Audio capture did not start. See capture-error.log and recording permission.")
                time.sleep(.05)
            recording_at = time.monotonic()
            time.sleep(1)
            spoken_at = time.monotonic() - recording_at
            run(["/usr/bin/afplay", str(fixture)])
            question_ended = time.monotonic() - recording_at
            child.wait(timeout=seconds + 3)
            if child.returncode:
                raise ValueError("Audio capture failed. See capture-error.log.")
    finally:
        stop(child)
    if engine_identity(pid) != identity:
        raise ValueError("The selected engine changed during capture.")
    result = analyze_reply(directory / "reply.wav", question_ended)
    return {"status": "evidence_captured", "question": question, "question_duration_s": duration,
            "question_started_s": round(spoken_at, 3), "timeline_poll_interval_s": .05, "engine_pid": pid,
            "question_ended_s": round(question_ended, 3),
            "path": "real speakers -> real mic -> AEC/VAD -> live provider -> native output tap",
            "analysis": result, "full_output_analysis": analyze(str(directory / "reply.wav")),
            "subjective_quality_passed": False}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--engine-pid", type=int, required=True)
    parser.add_argument("--output-dir", type=Path, required=True)
    parser.add_argument("--seconds", type=int, default=25, choices=range(10, 46))
    parser.add_argument("--question", default=QUESTION)
    parser.add_argument("--record-room", action="store_true", help="Also record the real room microphone (includes ambient sound)")
    args = parser.parse_args()
    if sys.platform != "darwin" or args.engine_pid <= 1:
        parser.error("Requires macOS and a live engine PID.")
    if not args.question.strip() or len(args.question.encode()) > 512:
        parser.error("Question must contain 1..512 UTF-8 bytes.")
    os.umask(0o077)
    directory = args.output_dir.expanduser().resolve()
    directory.mkdir(mode=0o700)  # Refuse to overwrite an earlier run.
    try:
        if args.record_room:
            with RoomRecording(directory, min(45, args.seconds + 10)) as room:
                report = capture(args.engine_pid, args.seconds, directory, args.question)
            report["room_capture"] = {key: str(value) if isinstance(value, Path) else value
                                      for key, value in asdict(room.result).items()}
        else:
            report = capture(args.engine_pid, args.seconds, directory, args.question)
    except (ValueError, OSError, subprocess.SubprocessError, InvalidAudio, ET.ParseError, RoomRecordingError) as error:
        detail = getattr(error, "stderr", None)
        report = {"status": "failed", "error": str(error), "detail": detail,
                  "subjective_quality_passed": False}
    (directory / "report.json").write_text(json.dumps(report, indent=2) + "\n")
    print(json.dumps(report, indent=2))
    return 2 if report["status"] == "failed" else 0


if __name__ == "__main__":
    sys.exit(main())
