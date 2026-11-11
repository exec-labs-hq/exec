import os
from pathlib import Path
import subprocess
import unittest
import tempfile
import wave
import struct
from unittest.mock import patch

from voice_physical import engine_identity, analyze_reply
from voice_audio_analysis import InvalidAudio
from voice_transcribe import occurrences


class PhysicalVoiceTests(unittest.TestCase):
    def test_audio_after_the_question_is_retained_at_its_actual_offset(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "valid.wav"
            with wave.open(str(path), "wb") as w:
                w.setnchannels(1); w.setsampwidth(2); w.setframerate(16000)
                samples = [0] * 40000 + [2000, -2000] * 8000
                w.writeframes(struct.pack(f"<{len(samples)}h", *samples))
            result = analyze_reply(path, 2)
            self.assertEqual(result["duration_s"], 1.5)
            self.assertEqual(result["voiced_duration_s"], 1)

    def test_audio_before_the_question_ends_is_not_reply_evidence(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "stale.wav"
            with wave.open(str(path), "wb") as w:
                w.setnchannels(1); w.setsampwidth(2); w.setframerate(16000)
                samples = [2000, -2000] * 16000 + [0] * (3 * 16000)
                w.writeframes(struct.pack(f"<{len(samples)}h", *samples))
            with self.assertRaises(InvalidAudio):
                analyze_reply(path, 3)

    def test_adjacent_repeated_sentences_cannot_pass_the_once_check(self):
        phrase = "The blue bicycle is beside the garden gate"
        self.assertEqual(occurrences(phrase + ". " + phrase + ".", phrase), 2)
        self.assertEqual(occurrences("Sure! " + phrase + ".", phrase), 1)
        self.assertEqual(occurrences("The bicycle is blue.", phrase), 0)
        self.assertEqual(occurrences("anything", ""), 0)

    @patch("voice_physical.run")
    def test_only_this_users_engine_can_be_selected(self, run):
        prefix = f"{os.getuid()} Mon Nov 9 15:32:26 2026 "
        for name in ("exec-audiod", "execd-aarch64-apple-darwin"):
            value = prefix + str(Path("/tmp") / name)
            run.return_value = subprocess.CompletedProcess([], 0, value)
            self.assertEqual(engine_identity(42), value)
        for value in (prefix + "/tmp/afplay", prefix + "/tmp/exec-danger",
                      f"{os.getuid()+1} Mon Nov 9 15:32:26 2026 /tmp/exec-audiod"):
            run.return_value = subprocess.CompletedProcess([], 0, value)
            with self.assertRaises(ValueError):
                engine_identity(42)


if __name__ == "__main__":
    unittest.main()
