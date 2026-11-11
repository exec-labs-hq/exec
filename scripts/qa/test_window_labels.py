"""Exact Stage selection without widening screen overlay control."""
import importlib.util
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location("qa_control", Path(__file__).with_name("control.py"))
control = importlib.util.module_from_spec(spec)
spec.loader.exec_module(control)


class WindowLabelsTest(unittest.TestCase):
    def test_stage_can_be_selected_exactly(self):
        self.assertEqual(control.window_label("teach-stage"), "teach-stage")

    def test_companion_can_be_selected_exactly(self):
        self.assertEqual(control.window_label("companion"), "companion")

    def test_overlays_and_lookalikes_remain_unavailable(self):
        for label in ("teach-overlay-1", "teach-stage-child", "teach-", "companion-child"):
            with self.subTest(label=label):
                with self.assertRaises(control.argparse.ArgumentTypeError):
                    control.window_label(label)


if __name__ == "__main__":
    unittest.main()
