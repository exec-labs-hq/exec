pub(super) const PLANNING_DRIVER: &str = r###"#!/usr/bin/env python3
"""Safely manage the current Exec Plan-mode run's Markdown artifacts."""

import os
import secrets
import stat
import sys
from pathlib import Path

MAX_BYTES = 64 * 1024
REQUIRED = ("request.md", "plan.md")
OPTIONAL = {
    "technical-prd": ("technical-prd.md", "technical-prd-template.md"),
    "design-prd": ("design-prd.md", "design-prd-template.md"),
}


def fail(message):
    print(f"exec-planning: {message}", file=sys.stderr)
    raise SystemExit(2)


def lstat(path):
    try:
        return path.lstat()
    except FileNotFoundError:
        return None


def safe_directory(path, required=True):
    metadata = lstat(path)
    if metadata is None:
        if required:
            fail(f"missing directory: {path}")
        return False
    if stat.S_ISLNK(metadata.st_mode) or not stat.S_ISDIR(metadata.st_mode):
        fail(f"unsafe directory: {path}")
    return True


def safe_regular(path, required=True):
    metadata = lstat(path)
    if metadata is None:
        if required:
            fail(f"missing file: {path.name}")
        return False
    if stat.S_ISLNK(metadata.st_mode) or not stat.S_ISREG(metadata.st_mode):
        fail(f"unsafe file: {path.name}")
    if metadata.st_size > MAX_BYTES:
        fail(f"file is too large: {path.name}")
    return True


def worktree_root():
    for candidate in (Path.cwd(), *Path.cwd().parents):
        git = candidate / ".git"
        metadata = lstat(git)
        if metadata is not None and not stat.S_ISLNK(metadata.st_mode):
            return candidate
    fail("run this command from the planning worktree")


def planning_directory():
    raw = os.environ.get("EXEC_PLANNING_DIR")
    if not raw:
        fail("EXEC_PLANNING_DIR is not available for this session")
    directory = Path(raw)
    if not directory.is_absolute():
        fail("planning directory is not absolute")
    raw_parts = directory.parts
    if "." in raw_parts or ".." in raw_parts or len(raw_parts) < 7:
        fail("planning directory has an unexpected layout")
    parts = raw_parts[-6:]
    if parts[0:2] != (".exec", "goals") or parts[3] != "runs" or parts[5] != "planning":
        fail("planning directory has an unexpected layout")
    root = Path(os.path.realpath(worktree_root()))
    canonical_directory = Path(os.path.realpath(directory))
    try:
        canonical_directory.relative_to(root)
    except ValueError:
        fail("planning directory is outside the worktree")
    run_id = os.environ.get("EXEC_RUN_ID")
    if run_id and parts[4] != run_id:
        fail("planning directory does not belong to this Run")
    safe_directory(root)
    prefix_length = len(raw_parts) - len(parts)
    for index in range(len(parts)):
        current = Path(*raw_parts[:prefix_length + index + 1])
        safe_directory(current)
    for name in REQUIRED:
        safe_regular(directory / name)
    return directory


def skill_directory():
    directory = Path(__file__).parent
    safe_directory(directory)
    return directory


def init():
    print(planning_directory())


def fsync_directory(directory):
    descriptor = os.open(directory, os.O_RDONLY)
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)


def create(kind):
    if kind not in OPTIONAL:
        fail("expected: create technical-prd | design-prd")
    directory = planning_directory()
    output_name, template_name = OPTIONAL[kind]
    output = directory / output_name
    if safe_regular(output, required=False):
        print(output)
        return
    template = skill_directory() / template_name
    safe_regular(template)
    contents = template.read_bytes()
    if len(contents) > MAX_BYTES:
        fail("template is too large")
    temporary = directory / f".{output_name}.{os.getpid()}.{secrets.token_hex(8)}.tmp"
    try:
        descriptor = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(descriptor, "wb") as handle:
            handle.write(contents)
            handle.flush()
            os.fsync(handle.fileno())
        os.link(temporary, output, follow_symlinks=False)
        temporary.unlink()
        fsync_directory(directory)
    except FileExistsError:
        safe_regular(output)
    finally:
        if lstat(temporary) is not None:
            temporary.unlink()
    print(output)


def validate_optional(directory, name, headings):
    path = directory / name
    if not safe_regular(path, required=False):
        return
    text = path.read_text(encoding="utf-8")
    if len(text.strip()) < 220:
        fail(f"{name} needs a substantive decision")
    if any(heading not in text for heading in headings):
        fail(f"{name} is missing required headings")
    placeholders = (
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
        "<specific desktop and mobile scenario>",
    )
    if any(marker in text for marker in placeholders):
        fail(f"{name} still contains template placeholders")


def validate():
    directory = planning_directory()
    plan = directory / "plan.md"
    text = plan.read_text(encoding="utf-8")
    headings = ("# Plan", "## Outcome", "## Evidence", "## Validation")
    if len(text.strip()) < 160:
        fail("plan.md needs a substantive plan")
    if any(heading not in text for heading in headings):
        fail("plan.md is missing required headings")
    if "## Steps" not in text and "## Ordered changes" not in text:
        fail("plan.md is missing ordered changes")
    if "<observable outcome>" in text or "<what changes and for whom>" in text:
        fail("plan.md still contains template placeholders")
    validate_optional(
        directory,
        "technical-prd.md",
        ("# Technical PRD:", "## Decision", "## Current evidence", "## Verification"),
    )
    validate_optional(
        directory,
        "design-prd.md",
        ("# Design PRD:", "## User outcome", "## States", "## Visual verification"),
    )
    print("planning artifacts are valid")


def main(arguments):
    if arguments == ["init"]:
        init()
    elif arguments == ["validate"]:
        validate()
    elif len(arguments) == 2 and arguments[0] == "create":
        create(arguments[1])
    elif arguments == ["status"]:
        directory = planning_directory()
        files = [name for name in (*REQUIRED, *(item[0] for item in OPTIONAL.values())) if safe_regular(directory / name, required=False)]
        print("\n".join(files))
    else:
        fail("usage: planning-driver.py init | status | validate | create <technical-prd|design-prd>")


if __name__ == "__main__":
    main(sys.argv[1:])
"###;
