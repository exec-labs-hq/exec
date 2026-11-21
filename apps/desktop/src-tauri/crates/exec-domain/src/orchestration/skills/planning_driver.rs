//! The planning driver entry point. The grammar, store, quality, and command modules sit beside it.

pub(super) const PLANNING_DRIVER: &str = r####"#!/usr/bin/env python3
"""Manage the plan folder in EXEC_PLANNING_DIR: create, edit, validate, transition."""

import sys

sys.dont_write_bytecode = True  # keep the published skill directory unchanged

from plan_commands import (  # noqa: E402
    cmd_checklist, cmd_create, cmd_init, cmd_set_status, cmd_status, cmd_validate,
)
from plan_store import fail  # noqa: E402

USAGE = (
    "usage: planning-driver.py init | status | validate"
    " | create <technical-prd|design-prd|decision> <slug>"
    " | set-status <plan|file> <drafting|planned|approved|building|reviewing|done>"
    ' | checklist <plan|file> add "<text>" | done <Cn> | undo <Cn>'
)


def main(arguments):
    count = len(arguments)
    if arguments == ["init"]:
        cmd_init()
    elif arguments == ["status"]:
        cmd_status()
    elif arguments == ["validate"]:
        cmd_validate()
    elif arguments == ["validate", "--grammar-only"]:
        cmd_validate(grammar_only=True)
    elif count == 3 and arguments[0] == "create":
        cmd_create(arguments[1], arguments[2])
    elif count == 3 and arguments[0] == "set-status":
        cmd_set_status(arguments[1], arguments[2])
    elif count == 4 and arguments[0] == "checklist":
        cmd_checklist(arguments[1], arguments[2], arguments[3])
    else:
        fail(USAGE)


if __name__ == "__main__":
    try:
        main(sys.argv[1:])
    except OSError as error:
        fail(f"could not use the plan folder: {error.__class__.__name__}")
"####;
