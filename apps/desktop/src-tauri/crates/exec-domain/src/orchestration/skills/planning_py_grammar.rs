//! Python mirror of the Rust plan grammar. Proven equal by the shared fixtures.

pub(super) const PLAN_GRAMMAR_PY: &str = r####""""The plan folder grammar.

This mirrors the Rust parser in exec-domain (src/exec/plan). Both are proven
equal by the shared fixtures in src/exec/plan/fixtures. Standard library only,
ASCII character classes, fullmatch, and line splitting on newline only.
"""

import re

CHECKLIST_MARKER = "<!-- exec-checklist:v1 agent-managed -->"
CHECKLIST_HEADING = "## Checklist"
NOTE_PENDING = "> Human approval required. Not approved yet."
NOTE_APPROVED = "> Approved by human."
STATUSES = ("drafting", "planned", "approved", "building", "reviewing", "done")
DOC_STATUSES = ("drafting", "planned", "building", "done")
PLAN_KINDS = ("feature", "bug", "ideation", "decision")
DOC_KINDS = ("technical-prd", "design-prd", "decision")
FIELD_KEYS = ("exec", "id", "kind", "status", "title", "summary", "updated")
MAX_ITEMS = 30

FOLDER_RE = re.compile(r"EXE-([1-9][0-9]{0,8})-[a-z0-9-]{1,40}")
ID_RE = re.compile(r"EXE-[1-9][0-9]{0,8}")
SLUG_RE = re.compile(r"[a-z0-9-]{1,40}")
UPDATED_RE = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z")
ITEM_RE = re.compile(r"- \[( |x)\] C([1-9][0-9]?) (.{1,100})")
FILE_RE = re.compile(
    r"(plan|request|technical-prd-[0-9]{2}-[a-z0-9-]{1,40}"
    r"|design-prd-[0-9]{2}-[a-z0-9-]{1,40}|decision-[a-z0-9-]{1,40})\.md"
)

MESSAGES = {
    "folder_name": "The plan folder name is not valid",
    "file_name": "The file name is not allowed in a plan folder",
    "header_delimiter": "The header must be lines 1 to 9, between two --- lines",
    "field_order": "A header field is missing, extra, or out of order",
    "bad_schema": "The exec line is not the expected schema",
    "bad_id": "The id is not valid",
    "id_mismatch": "The id does not match the folder name",
    "bad_kind": "The kind is not allowed",
    "kind_mismatch": "The kind does not match the file name",
    "bad_status": "The status is not allowed",
    "bad_title": "The title must be 1 to 80 characters",
    "bad_summary": "The summary must be 1 to 140 characters",
    "bad_updated": "The updated time must look like 2026-10-02T14:02:00Z",
    "missing_blank_line": "Line 10 must be blank",
    "bad_note": "Line 11 must start with > ",
    "checklist_missing": "A checklist is required",
    "checklist_duplicate": "There must be exactly one Checklist section",
    "checklist_marker": "The checklist must start with the agent-managed marker",
    "checklist_item": "A checklist line is not a valid item",
    "checklist_ids": "Checklist ids must be unique and ascending",
    "checklist_count": "A checklist needs 1 to 30 items",
    "checklist_forbidden": "This file must not have a checklist",
}


class PlanError(Exception):
    def __init__(self, code, line=None):
        super().__init__(code)
        self.code = code
        self.line = line

    def reason(self):
        message = MESSAGES[self.code]
        return message if self.line is None else f"{message} (line {self.line})"


class Document:
    """A validated plan file."""

    def __init__(self, kind, header, items):
        self.kind = kind  # plan, request, technical-prd, design-prd, decision
        self.header = header  # dict of header values, None for request
        self.items = items  # list of {number, text, done}, None without a checklist

    @property
    def status(self):
        return self.header["status"] if self.header else None

    @property
    def plan_kind(self):
        return self.header["kind"] if self.kind == "plan" else None


def split_lines(text):
    return [line[:-1] if line.endswith("\r") else line for line in text.split("\n")]


def trim(value):
    return value.strip(" \t")


def parse_folder(folder):
    match = FOLDER_RE.fullmatch(folder)
    if not match:
        raise PlanError("folder_name")
    return "EXE-" + match.group(1)


def classify_file(name):
    """The file kind for an allowed file name, or raise file_name."""
    if not FILE_RE.fullmatch(name):
        raise PlanError("file_name")
    stem = name[:-3]
    if stem in ("plan", "request"):
        return stem
    for prefix in ("technical-prd", "design-prd", "decision"):
        if stem.startswith(prefix + "-"):
            return prefix
    raise PlanError("file_name")


def field_value(line, key):
    if not line.startswith(key):
        return None
    rest = line[len(key):]
    if not rest.startswith(":"):
        return None
    value = rest[1:]
    if value == "":
        return ""
    if not value.startswith(" "):
        return None
    return trim(value[1:])


def value_error(key, value, schema, folder_id, kinds, expected_kind):
    if key == "exec" and value != schema:
        return "bad_schema"
    if key == "id":
        if not ID_RE.fullmatch(value):
            return "bad_id"
        if value != folder_id:
            return "id_mismatch"
    if key == "kind":
        if value not in kinds:
            return "bad_kind"
        if expected_kind is not None and value != expected_kind:
            return "kind_mismatch"
    if key == "status":
        if value not in (STATUSES if schema == "plan/v1" else DOC_STATUSES):
            return "bad_status"
    if key == "title" and not 1 <= len(value) <= 80:
        return "bad_title"
    if key == "summary" and not 1 <= len(value) <= 140:
        return "bad_summary"
    if key == "updated" and not UPDATED_RE.fullmatch(value):
        return "bad_updated"
    return None


def read_header(lines, schema, folder_id, kinds, expected_kind):
    if len(lines) < 9 or lines[0] != "---" or lines[8] != "---":
        raise PlanError("header_delimiter", 1)
    values = {}
    for index, key in enumerate(FIELD_KEYS):
        line_number = index + 2
        value = field_value(lines[index + 1], key)
        if value is None:
            raise PlanError("field_order", line_number)
        code = value_error(key, value, schema, folder_id, kinds, expected_kind)
        if code:
            raise PlanError(code, line_number)
        values[key] = value
    return values


def checklist_bounds(raw_lines):
    fence = None
    headings = []
    end = None
    for index, raw in enumerate(raw_lines):
        line = raw[:-1] if raw.endswith("\r") else raw
        spaces = len(line) - len(line.lstrip(" "))
        rest = line[spaces:]
        if fence is None:
            if spaces <= 3 and rest[:3] in ("```", "~~~"):
                ch = rest[0]
                count = len(rest) - len(rest.lstrip(ch))
                if ch == "~" or "`" not in rest[count:]:
                    fence = (ch, count)
                    continue
        else:
            ch, open_len = fence
            if spaces <= 3:
                count = len(rest) - len(rest.lstrip(ch))
                if count >= open_len and rest[count:].strip(" \t") == "":
                    fence = None
            continue
        if line == CHECKLIST_HEADING:
            headings.append(index)
            if len(headings) > 1:
                raise PlanError("checklist_duplicate", index + 1)
        elif headings and end is None and line.startswith("## "):
            end = index
    if not headings:
        return None
    return headings[0], (len(raw_lines) if end is None else end)


def parse_checklist(text):
    """Return a list of items, or None when there is no Checklist section."""
    lines = split_lines(text)
    bounds = checklist_bounds(lines)
    if bounds is None:
        return None
    start, end = bounds
    marker_seen = False
    items = []
    for index in range(start + 1, end):
        line = lines[index]
        if trim(line) == "":
            continue
        line_number = index + 1
        if not marker_seen:
            if line != CHECKLIST_MARKER:
                raise PlanError("checklist_marker", line_number)
            marker_seen = True
            continue
        match = ITEM_RE.fullmatch(line)
        if not match:
            raise PlanError("checklist_item", line_number)
        number = int(match.group(2))
        if items and number <= items[-1]["number"]:
            raise PlanError("checklist_ids", line_number)
        items.append({"number": number, "text": match.group(3), "done": match.group(1) == "x"})
        if len(items) > MAX_ITEMS:
            raise PlanError("checklist_count", line_number)
    if not marker_seen:
        raise PlanError("checklist_marker", start + 1)
    if not items:
        raise PlanError("checklist_count", start + 1)
    return items


def parse_document(folder, name, text):
    """Validate one file of the plan folder. First error wins, in Rust order."""
    folder_id = parse_folder(folder)
    kind = classify_file(name)
    if kind == "request":
        return Document("request", None, None)
    lines = split_lines(text)
    if kind == "plan":
        header = read_header(lines, "plan/v1", folder_id, PLAN_KINDS, None)
        if len(lines) < 10 or lines[9] != "":
            raise PlanError("missing_blank_line", 10)
        if len(lines) < 11 or not lines[10].startswith("> "):
            raise PlanError("bad_note", 11)
        checklist_allowed = header["kind"] in ("feature", "bug")
    else:
        header = read_header(lines, "doc/v1", folder_id, DOC_KINDS, kind)
        checklist_allowed = kind != "decision"
    items = parse_checklist(text)
    if items is None and checklist_allowed:
        raise PlanError("checklist_missing")
    if items is not None and not checklist_allowed:
        raise PlanError("checklist_forbidden")
    return Document(kind, header, items)
"####;
