//! The planning driver commands.

pub(super) const PLAN_COMMANDS_PY: &str = r####""""The planning-driver commands. Every write is atomic and re-validated."""

import re
import sys
from datetime import datetime, timezone

from plan_grammar import (
    DOC_STATUSES, ITEM_RE, NOTE_APPROVED, NOTE_PENDING, SLUG_RE, STATUSES,
    PlanError, checklist_bounds, field_value, parse_document, parse_folder,
)
from plan_quality import quality_errors
from plan_store import (
    MAX_FILES, allowed_names, create_file, fail, kind_of,
    plan_directory, read_regular, replace_file, skill_directory,
)

CREATABLE = ("technical-prd", "design-prd", "decision")
MAX_ITEM_NUMBER = 99


def now():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


class Entry:
    def __init__(self, name, text, doc, error):
        self.name, self.text, self.doc, self.error = name, text, doc, error

    def problems(self, grammar_only=False):
        if self.error:
            return [f"{self.name}: {self.error.code}: {self.error.reason()}"]
        if grammar_only:
            return []
        return [f"{self.name}: {problem}" for problem in quality_errors(self.doc.kind, self.text)]


def load_folder(directory, folder):
    names = allowed_names(directory)
    if len(names) > MAX_FILES:
        fail(f"a plan folder holds at most {MAX_FILES} files")
    entries = {}
    for name in names:
        text = read_regular(directory / name)
        try:
            entries[name] = Entry(name, text, parse_document(folder, name, text), None)
        except PlanError as error:
            entries[name] = Entry(name, text, None, error)
    return entries


def resolve_target(directory, target):
    """`plan` or a file stem (with or without .md) to an existing file name."""
    name = target if target.endswith(".md") else f"{target}.md"
    if name == "request.md" or name not in allowed_names(directory):
        fail(f"no such plan file: {target}")
    return name


def edit_lines(text):
    return text.split("\n")


def set_line(lines, index, value):
    lines[index] = value + ("\r" if lines[index].endswith("\r") else "")


def editable(lines, kind):
    return (
        len(lines) > (10 if kind == "plan" else 8)
        and lines[0].rstrip("\r") == "---"
        and lines[8].rstrip("\r") == "---"
        and field_value(lines[4].rstrip("\r"), "status") is not None
        and field_value(lines[7].rstrip("\r"), "updated") is not None
    )


def finish_write(directory, entry, new_text):
    """Re-validate a rewritten file before it replaces the original."""
    if entry.doc is not None:
        try:
            parse_document(directory.name, entry.name, new_text)
        except PlanError as error:
            fail(f"refusing to write an invalid {entry.name}: {error.code}")
    replace_file(directory, entry.name, entry.text, new_text)


def cmd_init():
    directory, _ = plan_directory()
    for name in ("request.md", "plan.md"):
        read_regular(directory / name)
    print(directory)


def cmd_status():
    directory, folder = plan_directory()
    for entry in load_folder(directory, folder).values():
        if entry.error:
            print(f"{entry.name} invalid {entry.error.code} -")
        elif entry.doc.kind == "request":
            print(f"{entry.name} request - -")
        else:
            doc = entry.doc
            kind = doc.plan_kind or doc.kind
            progress = "-" if doc.items is None else f"{sum(i['done'] for i in doc.items)}/{len(doc.items)}"
            print(f"{entry.name} {kind} {doc.status} {progress}")


def folder_problems(entries, grammar_only):
    problems = []
    if "plan.md" not in entries:
        problems.append("plan.md: missing")
    for entry in entries.values():
        problems.extend(entry.problems(grammar_only))
    return problems


def cmd_validate(grammar_only=False):
    directory, folder = plan_directory()
    problems = folder_problems(load_folder(directory, folder), grammar_only)
    if problems:
        for problem in problems:
            print(f"exec-planning: {problem}", file=sys.stderr)
        raise SystemExit(2)
    print("planning artifacts are valid")


def cmd_create(kind, slug):
    if kind not in CREATABLE:
        fail("expected: create technical-prd | design-prd | decision <slug>")
    if not SLUG_RE.fullmatch(slug):
        fail("the slug must be 1 to 40 characters of a-z, 0-9, and -")
    directory, folder = plan_directory()
    names = allowed_names(directory)
    if kind == "decision":
        name = f"decision-{slug}.md"
    else:
        same = [n for n in names if kind_of(n) == kind]
        existing = [n for n in same if n[len(kind) + 4:-3] == slug]
        if existing:
            print(directory / existing[0])
            return
        used = [int(n[len(kind) + 1:len(kind) + 3]) for n in same]
        number = max(used, default=0) + 1
        if number > MAX_ITEM_NUMBER:
            fail(f"no free {kind} number is left")
        name = f"{kind}-{number:02d}-{slug}.md"
    if name in names:
        print(directory / name)
        return
    plan = load_folder(directory, folder).get("plan.md")
    if plan is not None and not plan.error and plan.doc.status in ("reviewing", "done"):
        fail(f"cannot create {kind}: plan.md is {plan.doc.status}")
    if len(names) >= MAX_FILES:
        fail(f"a plan folder holds at most {MAX_FILES} files")
    template = read_regular(skill_directory() / f"{kind}-template.md")
    title = slug.replace("-", " ").strip().capitalize() or "Untitled"
    values = {"id": parse_folder(folder), "kind": kind, "title": title, "summary": title, "updated": now()}
    text = template
    for key, value in values.items():
        text = text.replace("{{" + key + "}}", value)
    try:
        parse_document(folder, name, text)
    except PlanError as error:
        fail(f"the {kind} template is not valid: {error.code}")
    create_file(directory, name, text)
    print(directory / name)


def unchecked(entry):
    return [i for i in (entry.doc.items or []) if not i["done"]]


def gate(entries, name, status):
    """Refuse a status change the flow does not allow. Returns nothing."""
    entry, plan = entries[name], entries.get("plan.md")
    kind = kind_of(name)
    if status != "drafting" and entry.error:
        fail(f"cannot set {status}: {entry.problems(True)[0]}")
    if (
        kind != "plan"
        and status != "done"
        and (entry.doc is None or entry.doc.status != status)
        and plan is not None
        and not plan.error
        and plan.doc.status in ("reviewing", "done")
    ):
        fail(f"cannot set {kind} {status}: plan.md is {plan.doc.status}")
    if status in ("planned", "approved"):
        problems = folder_problems(entries, False)
        if problems:
            fail(f"cannot set {status} until every file is valid: " + "; ".join(problems))
    elif status == "building":
        if plan is None or plan.error or plan.doc.status not in ("approved", "building", "reviewing"):
            fail("cannot set building: plan.md is not approved")
    elif status in ("reviewing", "done"):
        if status == "done" and (
            plan is None or plan.error or plan.doc.status not in ("approved", "building", "reviewing", "done")
        ):
            fail("cannot set done: plan.md is not approved")
        if status == "reviewing" and entry.doc.status not in ("building", "reviewing"):
            fail("cannot set reviewing: start building first")
        scope = entries.values() if kind == "plan" else [entry]
        broken = [e for e in scope if e.error]
        if broken:
            fail(f"cannot set {status}: " + broken[0].problems(True)[0])
        open_items = [f"{e.name} C{i['number']}" for e in scope for i in unchecked(e)]
        if open_items:
            fail(f"cannot set {status}, unchecked: " + ", ".join(open_items))


def cmd_set_status(target, status):
    if status not in STATUSES:
        fail("status must be one of: " + ", ".join(STATUSES))
    directory, folder = plan_directory()
    name = resolve_target(directory, target)
    entries = load_folder(directory, folder)
    entry, kind = entries[name], kind_of(name)
    if kind != "plan" and status not in DOC_STATUSES:
        fail(f"{status} is only for plan")
    gate(entries, name, status)
    if entry.doc is not None and entry.doc.status == status:
        print(f"{name} is already {status}")
        return
    lines = edit_lines(entry.text)
    if not editable(lines, kind):
        fail(f"fix the header of {name} by hand first: {entry.problems(True)[0]}")
    set_line(lines, 4, f"status: {status}")
    set_line(lines, 7, f"updated: {now()}")
    if kind == "plan":
        note = NOTE_PENDING if status in ("drafting", "planned") else NOTE_APPROVED
        set_line(lines, 10, note)
    finish_write(directory, entry, "\n".join(lines))
    print(f"{name} {status}")


def cmd_checklist(target, action, argument):
    if action not in ("add", "done", "undo"):
        fail('usage: checklist <file> add "<text>" | done <Cn> | undo <Cn>')
    directory, folder = plan_directory()
    name = resolve_target(directory, target)
    entries = load_folder(directory, folder)
    entry, plan = entries[name], entries.get("plan.md")
    if entry.error or entry.doc.items is None:
        fail(f"{name} has no valid checklist: " + (entry.problems(True)[0] if entry.error else "none"))
    if action in ("add", "undo") and plan is not None and not plan.error and plan.doc.status in ("reviewing", "done"):
        fail(f"cannot checklist {action}: plan.md is {plan.doc.status}")
    lines = edit_lines(entry.text)
    start, end = checklist_bounds(lines)
    if action == "add":
        message = f"{name} {add_item(lines, entry, start, end, argument)} added"
    else:
        message = set_item(lines, start, end, action == "done", argument, name)
        if message is None:
            print(f"{name} {argument} is already {'done' if action == 'done' else 'open'}")
            return
    set_line(lines, 7, f"updated: {now()}")
    finish_write(directory, entry, "\n".join(lines))
    print(message)


def add_item(lines, entry, start, end, text):
    text = text.strip(" \t")
    if not 1 <= len(text) <= 100 or any(ord(c) < 32 or ord(c) == 127 for c in text):
        fail("item text must be 1 to 100 printable characters on one line")
    number = entry.doc.items[-1]["number"] + 1
    if number > MAX_ITEM_NUMBER:
        fail("checklist ids are exhausted")
    last = max(i for i in range(start + 1, end) if lines[i].rstrip("\r").strip(" \t"))
    lines.insert(last + 1, f"- [ ] C{number} {text}" + ("\r" if lines[last].endswith("\r") else ""))
    return f"C{number}"


def set_item(lines, start, end, done, argument, name):
    if not re.fullmatch(r"C[1-9][0-9]?", argument):
        fail("expected an item id such as C3")
    for index in range(start + 1, end):
        match = ITEM_RE.fullmatch(lines[index].rstrip("\r"))
        if match and f"C{match.group(2)}" == argument:
            if (match.group(1) == "x") == done:
                return None
            set_line(lines, index, f"- [{'x' if done else ' '}] {argument} {match.group(3)}")
            return f"{name} {argument} {'done' if done else 'open'}"
    fail(f"{name} has no item {argument}")
"####;
