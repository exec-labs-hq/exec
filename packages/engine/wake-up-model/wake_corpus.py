"""Real human speech that must never wake Exec (LibriSpeech, CC BY 4.0), fetched and embedded.

Why: false wakes come from ordinary conversation ("exactly", "next step", "hey, except..."), and
the only cure is hearing a lot of it. `train-clean-100` adds 100 h, ~4.5M classifier windows, too
many to hold as features, so it is embedded once (float16, ~0.9 GB) and windows are cut from the
embeddings on demand: a sample for training, and every single window when mining hard negatives.
Subsets have disjoint speakers, so train never hears a val (dev-clean) or test (test-clean) voice.
"""

from __future__ import annotations

import shutil
import tarfile
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np

import wake_data as wd
import wake_windows as ww

SUBSETS = ("dev-clean", "dev-other", "test-clean", "test-other", "train-clean-100")
_URL = "https://openslr.elda.org/resources/12/{subset}.tar.gz"
BLOCK_SECONDS = 45.0
CHAPTERS_PER_TASK = 4
PART_BYTES = 64 << 20  # the mirror throttles each connection (~0.5 MB/s), so fetch ranges in parallel


def _download(url: str, dest: Path, workers: int = 8) -> None:
    """Fetch `url` as parallel byte ranges, then join them; each part is retried once."""
    with urllib.request.urlopen(urllib.request.Request(url, method="HEAD"), timeout=60) as r:
        size = int(r.headers["Content-Length"])
    parts = [(i, min(i + PART_BYTES, size) - 1) for i in range(0, size, PART_BYTES)]

    def get(span: tuple[int, int]) -> Path:
        part = dest.with_name(f"{dest.name}.{span[0]}")
        if part.exists() and part.stat().st_size == span[1] - span[0] + 1:
            return part
        for attempt in (0, 1):
            try:
                req = urllib.request.Request(url, headers={"Range": f"bytes={span[0]}-{span[1]}"})
                with urllib.request.urlopen(req, timeout=120) as r, open(part, "wb") as f:
                    shutil.copyfileobj(r, f)
                if part.stat().st_size == span[1] - span[0] + 1:
                    return part
            except OSError:
                if attempt:
                    raise
        raise OSError(f"short read for {part.name}")

    with ThreadPoolExecutor(workers) as pool:
        files = list(pool.map(get, parts))
    with open(dest, "wb") as out:
        for part in files:
            with open(part, "rb") as f:
                shutil.copyfileobj(f, out)
            part.unlink()


def fetch(corpus: Path) -> None:
    """Download and unpack each LibriSpeech subset once into `<corpus>/LibriSpeech/<subset>`."""
    corpus.mkdir(parents=True, exist_ok=True)
    for subset in SUBSETS:
        if (corpus / "LibriSpeech" / subset).is_dir():
            continue
        archive = corpus / f"{subset}.tar.gz.part"
        _download(_URL.format(subset=subset), archive)
        with tarfile.open(archive) as tar:
            tar.extractall(corpus, filter="data")
        archive.unlink()


def tasks(root: Path, seed: int) -> list[tuple[list[str], int]]:
    """`(chapter dirs, seed)` tasks, a few chapters each, in a fixed order."""
    chapters = sorted(str(d) for d in root.glob("*/*") if d.is_dir())
    return [(chapters[i:i + CHAPTERS_PER_TASK], seed + i) for i in range(0, len(chapters), CHAPTERS_PER_TASK)]


def chapter_embeddings(task: tuple[list[str], int]) -> list[np.ndarray]:
    """Worker: decode chapters, cut ~45 s blocks, return their augmented float16 embeddings."""
    dirs, seed = task
    rng = np.random.default_rng(seed)
    step = int(wd.RATE * BLOCK_SECONDS)
    out = []
    for d in dirs:
        pcm = wd.decode_flacs(sorted(Path(d).glob("*.flac")))
        out += [ww.augmented_embeddings(pcm[i:i + step], rng) for i in range(0, len(pcm), step) if len(pcm) - i > wd.RATE * 2]
    return out


def window_chunks(embeddings: list[np.ndarray], rows: int = 50_000):
    """Yield every 16-embedding classifier window (same layout as `wd.windows`) in float16 chunks."""
    out, n = [], 0
    for e in embeddings:
        if len(e) < wd.WINDOW:
            continue
        w = np.lib.stride_tricks.sliding_window_view(e, (wd.WINDOW, e.shape[1]))[:, 0]
        out.append(w.reshape(len(w), -1))
        n += len(w)
        if n >= rows:
            yield np.concatenate(out)
            out, n = [], 0
    if out:
        yield np.concatenate(out)


def sample_windows(embeddings: list[np.ndarray], keep: float, seed: int) -> np.ndarray:
    """A fixed random `keep` fraction of all windows (adjacent windows are near duplicates)."""
    rng = np.random.default_rng(seed)
    return np.concatenate([c[rng.random(len(c)) < keep] for c in window_chunks(embeddings)]).astype(np.float16)
