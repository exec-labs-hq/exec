"""Opt-in, bounded room-mic capture for physical voice QA (macOS, ffmpeg).

Ambient recording is OPT-IN: this module opens the default microphone only
when a caller explicitly enters RoomRecording. Nothing here runs on import.

Why raw PCM: ffmpeg `-f wav` on AVFoundation can hang on stop and leave
placeholder RIFF/data sizes (data4294967295). We record headerless s16le and
build room.wav from the bytes actually written, after ffmpeg has exited.

Schema (RoomRecording.result, a RoomResult, set after the block exits):
  raw_path, wav_path, log_path: Path   (room.raw, room.wav, room.log)
  frames: int                          (raw_bytes / 2, mono)
  duration_seconds: float              (frames / 48000)
  exit_code: int | None                (ffmpeg returncode; negative = signal)
  stop_signal: "none"|"SIGINT"|"SIGTERM"|"SIGKILL"
  forced_stop: bool                    (True when SIGTERM or SIGKILL was needed)
These report how the recorder stopped, NOT that recording quality passed.
"""
from __future__ import annotations

import os
import shutil
import signal
import subprocess
import time
import wave
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, Optional

SAMPLE_RATE = 48000
CHANNELS = 1
SAMPLE_WIDTH = 2
MAX_SECONDS = 45
MAX_RAW_BYTES = MAX_SECONDS * SAMPLE_RATE * CHANNELS * SAMPLE_WIDTH  # 4,320,000
READY_TIMEOUT_SECONDS = 8.0
STOP_GRACE_SECONDS = 1.0
POLL_INTERVAL_SECONDS = 0.05


class RoomRecordingError(RuntimeError):
    pass


@dataclass(frozen=True)
class RoomResult:
    raw_path: Path
    wav_path: Path
    log_path: Path
    frames: int
    duration_seconds: float
    exit_code: Optional[int]
    stop_signal: str
    forced_stop: bool


def find_ffmpeg() -> str:
    path = shutil.which("ffmpeg")
    if not path:
        raise RoomRecordingError("ffmpeg is required for room capture but was not found on PATH")
    return path


def build_command(ffmpeg: str, seconds: int, raw_path: Path) -> list[str]:
    return [
        ffmpeg, "-nostdin", "-hide_banner",
        "-f", "avfoundation", "-i", "none:default",
        "-t", str(seconds),
        "-ar", str(SAMPLE_RATE), "-ac", str(CHANNELS),
        "-c:a", "pcm_s16le", "-f", "s16le", "-flush_packets", "1",
        "-n", str(raw_path),
    ]


def raw_to_wav(raw_path: Path, wav_path: Path) -> int:
    """Write wav_path from the actual raw bytes. Returns frame count."""
    size = raw_path.stat().st_size
    if size == 0:
        raise RoomRecordingError("room recording is empty")
    if size % (SAMPLE_WIDTH * CHANNELS):
        raise RoomRecordingError(f"room recording has odd byte count {size}")
    if size > MAX_RAW_BYTES:
        raise RoomRecordingError(f"room recording is {size} bytes, over {MAX_RAW_BYTES}")
    with raw_path.open("rb") as src:
        data = src.read(MAX_RAW_BYTES + 1)
    if len(data) != size:
        raise RoomRecordingError("room recording changed size while reading")
    fd = os.open(wav_path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "wb") as out, wave.open(out, "wb") as w:
        w.setnchannels(CHANNELS)
        w.setsampwidth(SAMPLE_WIDTH)
        w.setframerate(SAMPLE_RATE)
        w.writeframes(data)
    return size // (SAMPLE_WIDTH * CHANNELS)


class RoomRecording:
    """Context manager: record up to `seconds` of default mic into `directory`.

    `directory` must be a fresh, existing, caller-owned directory; existing
    room.* files are never overwritten.
    """

    def __init__(
        self,
        directory: Path,
        seconds: int,
        *,
        ffmpeg: Optional[str] = None,
        popen: Callable[..., "subprocess.Popen"] = subprocess.Popen,
        sleep: Callable[[float], None] = time.sleep,
        monotonic: Callable[[], float] = time.monotonic,
    ) -> None:
        if isinstance(seconds, bool) or not isinstance(seconds, int) or not 1 <= seconds <= MAX_SECONDS:
            raise ValueError(f"seconds must be an integer in 1..{MAX_SECONDS}")
        self.directory = Path(directory)
        if self.directory.is_symlink() or not self.directory.is_dir():
            raise RoomRecordingError("directory must be an existing real directory")
        self.seconds = seconds
        self._ffmpeg = ffmpeg
        self._popen = popen
        self._sleep = sleep
        self._monotonic = monotonic
        self.raw_path = self.directory / "room.raw"
        self.wav_path = self.directory / "room.wav"
        self.log_path = self.directory / "room.log"
        self._proc = None
        self._log = None
        self.result: Optional[RoomResult] = None

    def __enter__(self) -> "RoomRecording":
        for p in (self.raw_path, self.wav_path, self.log_path):
            if os.path.lexists(p):
                raise RoomRecordingError(f"refusing to overwrite {p.name}")
        ffmpeg = self._ffmpeg or find_ffmpeg()
        fd = os.open(self.log_path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        self._log = os.fdopen(fd, "wb")
        try:
            self._proc = self._popen(
                build_command(ffmpeg, self.seconds, self.raw_path),
                stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=self._log,
                umask=0o077,
            )
            self._wait_ready()
        except BaseException:
            self._stop_and_close()
            raise
        return self

    def _wait_ready(self) -> None:
        deadline = self._monotonic() + READY_TIMEOUT_SECONDS
        while True:
            if self._proc.poll() is not None:
                raise RoomRecordingError(f"ffmpeg exited early with code {self._proc.returncode}; see room.log")
            try:
                if self.raw_path.stat().st_size > 0:
                    return
            except FileNotFoundError:
                pass
            if self._monotonic() >= deadline:
                raise RoomRecordingError("room capture produced no audio within 8s")
            self._sleep(POLL_INTERVAL_SECONDS)

    def _wait_exit(self, grace: float) -> bool:
        deadline = self._monotonic() + grace
        while self._proc.poll() is None:
            if self._monotonic() >= deadline:
                return False
            self._sleep(POLL_INTERVAL_SECONDS)
        return True

    def _stop_and_close(self) -> str:
        """Bounded SIGINT->SIGTERM->SIGKILL; always reaps and closes the log."""
        stop = "none"
        try:
            proc = self._proc
            if proc is not None and proc.poll() is None:
                for name, sig in (("SIGINT", signal.SIGINT), ("SIGTERM", signal.SIGTERM), ("SIGKILL", signal.SIGKILL)):
                    stop = name
                    try:
                        proc.send_signal(sig)
                    except ProcessLookupError:
                        break
                    if self._wait_exit(STOP_GRACE_SECONDS):
                        break
                if proc.poll() is None:
                    raise RoomRecordingError("ffmpeg did not exit after SIGKILL")
            if proc is not None:
                proc.wait(timeout=STOP_GRACE_SECONDS)
        finally:
            if self._log is not None:
                self._log.close()
                self._log = None
        return stop

    def __exit__(self, exc_type, exc, tb) -> bool:
        try:
            stop = self._stop_and_close()
            if exc_type is not None:
                return False
            frames = raw_to_wav(self.raw_path, self.wav_path)
            code = self._proc.returncode
            self.result = RoomResult(
                self.raw_path, self.wav_path, self.log_path, frames,
                frames / SAMPLE_RATE, code, stop, stop in ("SIGTERM", "SIGKILL"),
            )
        except BaseException:
            if exc_type is not None:
                return False  # do not mask the caller's error
            raise
        return False
