//! Safe file access and content checks for the planning driver.

pub(super) const PLAN_STORE_PY: &str = r####""""Safe, atomic access to one plan folder. Standard library only."""

import os
import secrets
import stat
import sys
from pathlib import Path

from plan_grammar import FILE_RE, FOLDER_RE

MAX_BYTES = 64 * 1024
MAX_FILES = 16
ORDER = ("plan", "request", "technical-prd", "design-prd", "decision")


def fail(message):
    print(f"exec-planning: {message}", file=sys.stderr)
    raise SystemExit(2)


def lstat(path):
    try:
        return path.lstat()
    except FileNotFoundError:
        return None


def safe_directory(path):
    metadata = lstat(path)
    if metadata is None:
        fail(f"missing directory: {path.name}")
    if stat.S_ISLNK(metadata.st_mode) or not stat.S_ISDIR(metadata.st_mode):
        fail(f"unsafe directory: {path.name}")


def worktree_root():
    for candidate in (Path.cwd(), *Path.cwd().parents):
        metadata = lstat(candidate / ".git")
        if metadata is not None and not stat.S_ISLNK(metadata.st_mode):
            return candidate
    fail("run this command from the planning worktree")


def plan_directory():
    """Return (directory, folder name) for EXEC_PLANNING_DIR, or fail."""
    raw = os.environ.get("EXEC_PLANNING_DIR")
    if not raw:
        fail("EXEC_PLANNING_DIR is not available for this session")
    directory = Path(raw)
    if not directory.is_absolute() or ".." in directory.parts:
        fail("planning directory has an unexpected layout")
    parts = directory.parts
    if len(parts) < 4 or parts[-3:-1] != (".exec", "plans") or not FOLDER_RE.fullmatch(parts[-1]):
        fail("planning directory has an unexpected layout")
    root = Path(os.path.realpath(worktree_root()))
    if Path(os.path.realpath(directory)) != root / ".exec" / "plans" / parts[-1]:
        fail("planning directory is outside the worktree")
    safe_directory(root)
    for depth in (3, 2, 1):
        safe_directory(Path(*parts[:len(parts) - depth + 1]))
    return directory, parts[-1]


def skill_directory():
    directory = Path(__file__).parent
    safe_directory(directory)
    return directory


def read_regular(path):
    """Read one regular, non-link file of at most MAX_BYTES, or fail."""
    try:
        descriptor = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
    except FileNotFoundError:
        fail(f"missing file: {path.name}")
    except OSError:
        fail(f"unsafe file: {path.name}")
    with os.fdopen(descriptor, "rb") as handle:
        if not stat.S_ISREG(os.fstat(handle.fileno()).st_mode):
            fail(f"unsafe file: {path.name}")
        data = handle.read(MAX_BYTES + 1)
    if len(data) > MAX_BYTES:
        fail(f"file is too large: {path.name}")
    try:
        return data.decode("utf-8")
    except UnicodeDecodeError:
        fail(f"file is not valid UTF-8: {path.name}")


def kind_of(name):
    stem = name[:-3]
    for prefix in ORDER[2:]:
        if stem.startswith(prefix + "-"):
            return prefix
    return stem


def allowed_names(directory):
    """Allowed plan file names present in the folder, in display order."""
    names = []
    with os.scandir(directory) as entries:
        for entry in entries:
            if FILE_RE.fullmatch(entry.name):
                names.append(entry.name)
    names.sort(key=lambda name: (ORDER.index(kind_of(name)), name))
    return names


def fsync_directory(directory):
    descriptor = os.open(directory, os.O_RDONLY)
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)


def write_temporary(directory, name, text, mode):
    """Write and fsync a staging file in the folder. Never a name the board reads."""
    data = text.encode("utf-8")
    if len(data) > MAX_BYTES:
        fail(f"file would be too large: {name}")
    temporary = directory / f".{name}.{os.getpid()}.{secrets.token_hex(8)}.tmp"
    descriptor = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    try:
        with os.fdopen(descriptor, "wb") as handle:
            if hasattr(os, "fchmod"):
                os.fchmod(handle.fileno(), mode)
            handle.write(data)
            handle.flush()
            os.fsync(handle.fileno())
    except BaseException:
        temporary.unlink(missing_ok=True)
        raise
    return temporary


def replace_file(directory, name, expected, text):
    """Atomically replace a file that still holds `expected`, or fail.

    The re-read narrows the window against a person saving the same file.
    """
    path = directory / name
    mode = stat.S_IMODE(path.lstat().st_mode)
    temporary = write_temporary(directory, name, text, mode)
    try:
        if read_regular(path) != expected:
            fail(f"{name} changed while it was being updated, try again")
        os.replace(temporary, path)
        fsync_directory(directory)
    finally:
        temporary.unlink(missing_ok=True)


def create_file(directory, name, text):
    """Create a new file; return False when it already exists."""
    path = directory / name
    temporary = write_temporary(directory, name, text, 0o644)
    try:
        os.link(temporary, path, follow_symlinks=False)
    except FileExistsError:
        read_regular(path)
        return False
    finally:
        temporary.unlink(missing_ok=True)
    fsync_directory(directory)
    return True
"####;

pub(super) const PLAN_QUALITY_PY: &str = r####""""Content checks on top of the grammar: a template must not pass as a plan."""

from plan_grammar import split_lines

HEADINGS = {
    "plan": ("# Plan", "## Outcome", "## Evidence", "## Validation"),
    "technical-prd": ("# Technical PRD:", "## Decision", "## Current evidence", "## Verification"),
    "design-prd": ("# Design PRD:", "## User outcome", "## States", "## Visual verification"),
    "decision": ("# Decision:", "## Context", "## Decision", "## Consequences"),
}
MIN_BODY = {"plan": 160, "technical-prd": 220, "design-prd": 220, "decision": 120}
HEADER_LINES = {"plan": 11}
PLACEHOLDERS = (
    "{{", "<observable outcome>", "<what changes and for whom>", "<first verifiable step>",
    "<decision>", "<the technical outcome>", "<intentionally excluded work>",
    "<path or API>", "<observed behavior>", "<planned change>",
    "<what remains safe>", "<must always remain true>",
    "<migration, rollback, failure, or security behavior>",
    "<latency, queue, storage, concurrency, or startup bound>",
    "<authorization, secret, privacy, or retention rule>",
    "<targeted automated test and end-to-end evidence>", "<material uncertainty>",
    "<answer or accountable owner>", "<proof before implementation>", "<experience>",
    "<What a person can now understand or complete.>", "<user-visible outcome>",
    "<visual or interaction work intentionally excluded>", "<trigger>",
    "<screen or panel>", "<user job>", "<component or token to reuse>",
    "<mobile or narrow-layout rule>", "<keyboard, focus, screen-reader, or motion rule>",
    "<draft or final text>", "<how the person recovers>",
    "<specific desktop and mobile scenario>", "<what was decided and why>",
    "<what is now easier or harder>", "<situation that forced the choice>",
    "<rejected option and why>",
)


def quality_errors(kind, text):
    """Human-readable problems with a grammatically valid file. Empty means fine."""
    if kind == "request":
        return []
    lines = split_lines(text)
    body = "\n".join(lines[HEADER_LINES.get(kind, 10):])
    problems = []
    if len(body.strip()) < MIN_BODY[kind]:
        problems.append("needs a substantive body")
    if any(heading not in body for heading in HEADINGS[kind]):
        problems.append("is missing required headings")
    if kind == "plan" and "## Steps" not in body and "## Ordered changes" not in body:
        problems.append("is missing ordered changes")
    if any(marker in text for marker in PLACEHOLDERS):
        problems.append("still contains template placeholders")
    return problems
"####;
