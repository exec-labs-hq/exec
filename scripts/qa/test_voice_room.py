"""Unit tests for voice_room. Uses fake subprocesses only: no mic, ffmpeg, or devices."""
import signal
import tempfile
import unittest
import wave
from pathlib import Path

import voice_room as vr


class FakeClock:
    def __init__(self):
        self.t = 0.0

    def monotonic(self):
        return self.t

    def sleep(self, s):
        self.t += s


class FakeProc:
    """Exits only when it receives a signal in `dies_on` (or on its own if None)."""

    def __init__(self, raw_path, payload, dies_on=(signal.SIGINT,), exited=None):
        self.raw_path, self.payload, self.dies_on = raw_path, payload, dies_on
        self.returncode = exited
        self.signals = []
        if payload is not None:
            Path(raw_path).write_bytes(payload)

    def poll(self):
        return self.returncode

    def send_signal(self, sig):
        self.signals.append(sig)
        if sig in self.dies_on:
            self.returncode = -int(sig)

    def wait(self, timeout=None):
        return self.returncode


def make(tmp, seconds=5, payload=b"\x01\x00" * 480, **kw):
    clock = FakeClock()
    holder = {}

    def popen(cmd, **popen_kw):
        holder["cmd"], holder["kw"] = cmd, popen_kw
        holder["proc"] = FakeProc(cmd[-1], payload, **kw)
        return holder["proc"]

    rec = vr.RoomRecording(Path(tmp), seconds, ffmpeg="/fake/ffmpeg", popen=popen,
                           sleep=clock.sleep, monotonic=clock.monotonic)
    return rec, holder, clock


class RoomTests(unittest.TestCase):
    def setUp(self):
        self._d = tempfile.TemporaryDirectory()
        self.tmp = self._d.name
        self.addCleanup(self._d.cleanup)

    def test_valid_wav_uses_actual_frames_and_command(self):
        rec, h, _ = make(self.tmp, seconds=7)
        with rec:
            pass
        r = rec.result
        self.assertEqual(r.frames, 480)
        self.assertEqual(r.stop_signal, "SIGINT")
        self.assertFalse(r.forced_stop)
        with wave.open(str(r.wav_path), "rb") as w:
            self.assertEqual((w.getnchannels(), w.getsampwidth(), w.getframerate(), w.getnframes()),
                             (1, 2, 48000, 480))
        cmd = h["cmd"]
        self.assertEqual(cmd[-4:], ["-flush_packets", "1", "-n", str(rec.raw_path)])
        self.assertIn("none:default", cmd)
        self.assertEqual(cmd[cmd.index("-t") + 1], "7")
        self.assertEqual(cmd[cmd.index("-f", cmd.index("-c:a")) + 1], "s16le")
        self.assertEqual(h["kw"]["stdout"], vr.subprocess.DEVNULL)
        self.assertTrue(r.log_path.exists())

    def test_stop_escalates_int_term_kill_bounded(self):
        rec, h, clock = make(self.tmp, dies_on=(signal.SIGKILL,))
        with rec:
            pass
        self.assertEqual(h["proc"].signals, [signal.SIGINT, signal.SIGTERM, signal.SIGKILL])
        self.assertTrue(rec.result.forced_stop)
        self.assertEqual(rec.result.stop_signal, "SIGKILL")
        self.assertEqual(rec.result.exit_code, -9)
        self.assertLess(clock.t, 4.0)

    def test_self_exit_needs_no_signal(self):
        rec, h, _ = make(self.tmp, dies_on=())
        with rec:
            h["proc"].returncode = 0
        self.assertEqual(h["proc"].signals, [])
        self.assertEqual((rec.result.stop_signal, rec.result.exit_code), ("none", 0))

    def test_bad_sizes_rejected(self):
        for payload, text in ((b"\x00", "odd"), (b"\x00\x00" * (vr.MAX_RAW_BYTES // 2 + 1), "over")):
            with tempfile.TemporaryDirectory() as d:
                rec, _, _ = make(d, payload=payload)
                with self.assertRaisesRegex(vr.RoomRecordingError, text):
                    with rec:
                        pass
                self.assertFalse((Path(d) / "room.wav").exists())
        with tempfile.TemporaryDirectory() as d:  # empty raw never becomes ready
            rec, h, _ = make(d, payload=b"")
            with self.assertRaisesRegex(vr.RoomRecordingError, "no audio"):
                rec.__enter__()
            self.assertTrue(h["proc"].signals)  # recorder was stopped
            self.assertIsNone(rec._log)

    def test_early_exit_errors_and_cleans_up(self):
        rec, h, _ = make(self.tmp, payload=None, exited=1)
        with self.assertRaisesRegex(vr.RoomRecordingError, "exited early"):
            rec.__enter__()
        self.assertIsNone(rec._log)

    def test_cleanup_failure_when_unkillable_still_closes_log(self):
        rec, h, _ = make(self.tmp, dies_on=())
        with self.assertRaisesRegex(vr.RoomRecordingError, "did not exit"):
            with rec:
                pass
        self.assertIsNone(rec._log)
        self.assertEqual(len(h["proc"].signals), 3)

    def test_body_error_not_masked_and_no_overwrite(self):
        rec, _, _ = make(self.tmp)
        with self.assertRaises(KeyError):
            with rec:
                raise KeyError("x")
        self.assertFalse((Path(self.tmp) / "room.wav").exists())
        rec2, _, _ = make(self.tmp)
        with self.assertRaisesRegex(vr.RoomRecordingError, "overwrite"):
            rec2.__enter__()

    def test_input_validation_and_missing_ffmpeg(self):
        for bad in (0, 46, 1.5, True):
            with self.assertRaises(ValueError):
                vr.RoomRecording(Path(self.tmp), bad)
        with self.assertRaises(vr.RoomRecordingError):
            vr.RoomRecording(Path(self.tmp) / "missing", 5)
        orig = vr.shutil.which
        vr.shutil.which = lambda _n: None
        try:
            with self.assertRaisesRegex(vr.RoomRecordingError, "ffmpeg"):
                vr.find_ffmpeg()
        finally:
            vr.shutil.which = orig


if __name__ == "__main__":
    unittest.main()
