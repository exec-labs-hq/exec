"""Unit tests for the Hey Exec wake-up model pipeline (splits, gate, DSP, ONNX export, manifest).

Runs pure-stdlib contract tests (disjoint splits, shared gate test vectors, manifest SHA-256)
on any Python 3 interpreter, and runs full DSP + ONNX/Platt parity tests when the training
virtualenv (`numpy`, `scipy`, `onnxruntime`, `scikit-learn`) is active.
"""

from __future__ import annotations

import hashlib
import json
import re
import tempfile
import unittest
from pathlib import Path

from wake_gate import gate_wakes, load_gate_vectors, poisson_rate_ci, run_gate, wilson_ci

try:
    import numpy as np
    import onnxruntime as ort
    from sklearn.neural_network import MLPClassifier

    import wake_augment as tr_aug
    import wake_data as wd
    import wake_eval_augment as ev_aug
    import wake_sources as ws
    from wake_export import export

    HAS_ML_DEPS = True
except ImportError:
    HAS_ML_DEPS = False

HERE = Path(__file__).resolve().parent


class WakeModelUnitTests(unittest.TestCase):
    def test_splits_are_disjoint_by_speaker_family_and_sentence(self) -> None:
        splits = json.loads((HERE / "splits.json").read_text())
        self.assertEqual(set(splits["voices"].keys()), {"train", "val", "test"})
        families = {
            split: {v.split(" (")[0] for v in voices}
            for split, voices in splits["voices"].items()
        }
        self.assertFalse(families["train"] & families["val"])
        self.assertFalse(families["train"] & families["test"])
        self.assertFalse(families["val"] & families["test"])

        norm = lambda s: re.sub(r"[^a-z0-9]+", " ", s.lower()).strip()
        sentences = {
            split: {norm(s) for s in splits["negatives"][split]["short"] + splits["negatives"][split]["docs"]}
            for split in ("train", "val", "test")
        }
        self.assertFalse(sentences["train"] & sentences["val"])
        self.assertFalse(sentences["train"] & sentences["test"])
        self.assertFalse(sentences["val"] & sentences["test"])
        for split, pool in sentences.items():
            self.assertGreater(len(pool), 50, split)
            for s in pool:
                self.assertNotIn("hey exec", s)

    def test_tts_speakers_never_cross_splits(self) -> None:
        import wake_tts as tts

        for voice, (_, _, count) in tts.VOICES.items():
            parts = {sp: set(tts.speakers(voice, sp)) for sp in ("train", "val", "test")}
            self.assertFalse(parts["train"] & parts["val"], voice)
            self.assertFalse(parts["train"] & parts["test"], voice)
            self.assertFalse(parts["val"] & parts["test"], voice)
            self.assertEqual(set().union(*parts.values()), set(range(count)), voice)
            self.assertTrue(parts["val"] and parts["test"], voice)

    def test_gate_matches_shared_test_vectors(self) -> None:
        spec = load_gate_vectors(HERE / "gate_vectors.json")
        cfg = spec["config"]
        for case in spec["cases"]:
            events = run_gate(
                case["scores"],
                threshold=cfg["threshold"],
                confirm_chunks=cfg["confirm_chunks"],
                confirm_window=cfg["confirm_window"],
                cooldown_chunks=cfg["cooldown_chunks"],
            )
            indices = [idx for idx, _ in events]
            self.assertEqual(indices, case["expected_indices"], case["name"])
            self.assertEqual(
                gate_wakes(
                    case["scores"],
                    cfg["threshold"],
                    cfg["confirm_chunks"],
                    cfg["confirm_window"],
                    cfg["cooldown_chunks"],
                ),
                len(case["expected_indices"]),
                case["name"],
            )

    def test_wilson_confidence_intervals_are_bounded_and_monotonic(self) -> None:
        lo0, hi0 = wilson_ci(0, 50)
        lo1, hi1 = wilson_ci(45, 50)
        self.assertEqual(lo0, 0.0)
        self.assertLess(hi0, 0.1)
        self.assertGreater(lo1, 0.75)
        self.assertLessEqual(hi1, 1.0)

    def test_shipped_manifest_matches_onnx_digest_when_present(self) -> None:
        manifest_path = HERE / "manifest.json"
        onnx_path = HERE / "hey_exec.onnx"
        if not manifest_path.exists():
            return
        manifest = json.loads(manifest_path.read_text())
        digest = hashlib.sha256(onnx_path.read_bytes()).hexdigest()
        self.assertEqual(manifest["onnx_sha256"], digest)
        self.assertEqual(manifest["onnx_bytes"], onnx_path.stat().st_size)

    def test_shipped_phrase_model_stays_within_its_memory_budget(self) -> None:
        # Resident whenever wake listening is on; must match MAX_ONNX_BYTES in train_hey_exec.py.
        self.assertLessEqual((HERE / "hey_exec.onnx").stat().st_size, 200 * 1024)

    @unittest.skipUnless(HAS_ML_DEPS, "training ML dependencies not installed in active interpreter")
    def test_poisson_ci_and_independent_augmentations(self) -> None:
        plo0, phi0 = poisson_rate_ci(0, 5.0)
        self.assertEqual(plo0, 0.0)
        self.assertAlmostEqual(phi0, 3.688879 / 5.0, places=2)

        rng = np.random.default_rng(42)
        t = np.arange(wd.RATE, dtype=np.float32) / wd.RATE
        clean = (np.sin(2.0 * np.pi * 220.0 * t) * 8000.0).astype(np.float32)

        r_train = tr_aug.room(clean, np.random.default_rng(7), tail=0.5, wet=0.6)
        r_eval = ev_aug.shoebox_reverb(clean, rt60=0.5, wet=0.6)
        self.assertTrue(np.isfinite(r_train).all() and np.isfinite(r_eval).all())
        n = min(len(r_train), len(r_eval))
        self.assertGreater(np.abs(r_train[:n] - r_eval[:n]).mean(), 10.0)

        faster = ev_aug.phase_vocoder_stretch(clean, 1.25)
        slower = ev_aug.phase_vocoder_stretch(clean, 0.8)
        self.assertLess(len(faster), len(clean))
        self.assertGreater(len(slower), len(clean))

        shifted = ev_aug.pitch_shift_fixed_tempo(clean, 2.0)
        self.assertEqual(len(shifted), len(clean))
        self.assertTrue(np.isfinite(shifted).all())

        mic = ev_aug.desk_mic_saturation(clean)
        babble = ev_aug.cafe_babble_and_hum(wd.RATE * 2, rng)
        self.assertEqual(len(mic), len(clean))
        self.assertEqual(len(babble), wd.RATE * 2)
        self.assertTrue(np.isfinite(mic).all() and np.isfinite(babble).all())

    @unittest.skipUnless(HAS_ML_DEPS, "training ML dependencies not installed in active interpreter")
    def test_piper_items_use_only_their_split_speakers_and_every_pronunciation(self) -> None:
        import wake_tts as tts

        splits = wd.load_splits()
        for i, split in enumerate(ws.SPLITS):
            pos, neg = ws.piper_items(splits, split, 1000 + i)
            for voice, speaker, _, _ in pos + neg:
                self.assertEqual(tts.split_of(speaker), split)
            self.assertEqual({t for _, _, t, _ in pos}, set(splits["positives"]))
            self.assertFalse({t for _, _, t, _ in neg} & set(splits["positives"]))

    @unittest.skipUnless(HAS_ML_DEPS, "training ML dependencies not installed in active interpreter")
    def test_trim_cuts_silence_so_the_label_lands_on_the_phrase_end(self) -> None:
        t = np.arange(wd.RATE // 2, dtype=np.float32) / wd.RATE
        tone = (np.sin(2.0 * np.pi * 300.0 * t) * 8000.0).astype(np.float32)
        silence = np.full(wd.RATE // 2, 3.0, dtype=np.float32)
        trimmed = ws.trim(np.concatenate([silence, tone, silence]))
        self.assertLess(abs(len(trimmed) - len(tone)), int(0.08 * wd.RATE))
        self.assertEqual(len(ws.trim(np.zeros(0, dtype=np.float32))), 0)

    @unittest.skipUnless(HAS_ML_DEPS, "training ML dependencies not installed in active interpreter")
    def test_say_keeps_only_complete_wavs_after_a_hang(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            full, cut = Path(tmp) / "full.wav", Path(tmp) / "cut.wav"
            payload = b"\x01\x00" * 4000
            header = b"RIFF\x00\x00\x00\x00WAVEdata" + len(payload).to_bytes(4, "little")
            full.write_bytes(header + payload)
            cut.write_bytes(header + payload[:2000])
            self.assertTrue(wd._complete_wav(full))
            self.assertFalse(wd._complete_wav(cut))
            self.assertFalse(wd._complete_wav(Path(tmp) / "missing.wav"))

    @unittest.skipUnless(HAS_ML_DEPS, "training ML dependencies not installed in active interpreter")
    def test_onnx_export_folds_scaling_and_platt_calibration_with_exact_parity(self) -> None:
        rng = np.random.default_rng(123)
        x = rng.normal(2.5, 1.7, size=(120, 16 * 96)).astype(np.float32)
        y = (x[:, 0] + x[:, 1] > 5.0).astype(np.int8)
        mean = x.mean(axis=0)
        scale = x.std(axis=0) + 1e-3
        clf = MLPClassifier((16,), max_iter=200, random_state=3)
        clf.fit((x - mean) / scale, y)

        cal_a, cal_b = 1.35, -0.42
        with tempfile.TemporaryDirectory() as tmp:
            onnx_path = Path(tmp) / "probe.onnx"
            export(clf, mean, scale, onnx_path, calibration=(cal_a, cal_b))
            sess = ort.InferenceSession(str(onnx_path))

            sample = x[:5]
            normed = (sample - mean) / scale
            hidden = np.maximum(0.0, normed @ clf.coefs_[0] + clf.intercepts_[0])
            logit = (hidden @ clf.coefs_[1] + clf.intercepts_[1]).reshape(-1)
            expected = 1.0 / (1.0 + np.exp(-(cal_a * logit + cal_b)))

            for i in range(len(sample)):
                got = sess.run(None, {"input": sample[i].reshape(1, 16, 96)})[0][0, 0]
                self.assertAlmostEqual(float(got), float(expected[i]), places=5)


if __name__ == "__main__":
    unittest.main()
