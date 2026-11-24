"""Write a trained scikit-learn classifier as a tiny ONNX graph the engine can run."""

from pathlib import Path

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper

WINDOW, EMBED = 16, 96


def export(
    model,
    mean: np.ndarray,
    scale: np.ndarray,
    path: Path,
    calibration: tuple[float, float] = (1.0, 0.0),
) -> None:
    """Fold input standardization into layer 1 and Platt calibration into layer 2."""
    cal_a, cal_b = float(calibration[0]), float(calibration[1])
    w1 = (model.coefs_[0] / scale[:, None]).astype(np.float32)
    b1 = (model.intercepts_[0] - (mean / scale) @ model.coefs_[0]).astype(np.float32)
    w2 = (model.coefs_[1] * cal_a).astype(np.float32)
    b2 = (model.intercepts_[1] * cal_a + cal_b).astype(np.float32)
    nodes = [
        helper.make_node("Flatten", ["input"], ["flat"], axis=1),
        helper.make_node("Gemm", ["flat", "w1", "b1"], ["h"]),
        helper.make_node("Relu", ["h"], ["r"]),
        helper.make_node("Gemm", ["r", "w2", "b2"], ["z"]),
        helper.make_node("Sigmoid", ["z"], ["score"]),
    ]
    graph = helper.make_graph(
        nodes, "hey_exec",
        [helper.make_tensor_value_info("input", TensorProto.FLOAT, [1, WINDOW, EMBED])],
        [helper.make_tensor_value_info("score", TensorProto.FLOAT, [1, 1])],
        [numpy_helper.from_array(a, n) for a, n in [(w1, "w1"), (b1, "b1"), (w2, "w2"), (b2, "b2")]],
    )
    out = helper.make_model(graph, opset_imports=[helper.make_opsetid("", 13)])
    out.ir_version = 8
    onnx.checker.check_model(out)
    path.write_bytes(out.SerializeToString())
