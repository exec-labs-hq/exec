# Grep recipes

Call `memory_overview` first. Set `MEM` to its own-worktree project lane and `PERSONAL` to its personal lane, both absolute paths. Do not use the Console's union paths.
These recipes are a conservative header aid, not the full note reader. For skipped, uncertain or concurrently edited files, use `memory_overview`/`memory_retrieve`; obtain write preconditions only through retrieve.
Requires a POSIX shell, `awk`, `wc` and `rg`. If one is unavailable, use the tools.

```sh
LANE="${MEM:?Set MEM from memory_overview}"
LANE_SCOPE=project
```

Install these functions in the current shell, not on disk:

```sh
note_header() {
  [ -f "$1" ] && [ ! -L "$1" ] || return 2
  case "$1" in /*) ;; *) return 2 ;; esac
  parent=${1%/*}
  while [ "$parent" != / ]; do
    [ ! -L "$parent" ] || return 2
    parent=${parent%/*}; [ -n "$parent" ] || parent=/
  done
  [ "$(wc -c < "$1")" -le 65536 ] || return 2
  awk -v scope="$2" -v name="${1##*/}" '
    function bad() { invalid = 1 }
    function valid_time(t, y, m, d, days) {
      if (t !~ /^[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9]Z$/) return 0
      y = substr(t, 1, 4) + 0; m = substr(t, 6, 2) + 0; d = substr(t, 9, 2) + 0
      if (m < 1 || m > 12) return 0
      days = m == 2 ? 28 + (y % 4 == 0 && (y % 100 != 0 || y % 400 == 0)) : (m == 4 || m == 6 || m == 9 || m == 11 ? 30 : 31)
      return d >= 1 && d <= days && substr(t, 12, 2) + 0 <= 23 && substr(t, 15, 2) + 0 <= 59 && substr(t, 18, 2) + 0 <= 59
    }
    NR == 1 { if ($0 != "---") bad(); open = 1; next }
    /^(<<<<<<<|=======|>>>>>>>)/ { bad() }
    open && $0 == "---" { open = 0; closed = 1; next }
    open {
      colon = index($0, ":")
      if (!colon) { bad(); next }
      key = substr($0, 1, colon - 1)
      value = substr($0, colon + 1); sub(/^ /, "", value)
      if (key !~ /^(exec-memory|id|scope|title|status|labels|applies_when|ref|revision|created|created_by|updated|updated_by|archived_at|superseded_by)$/) bad()
      if (++seen[key] > 1 && key != "ref") bad()
      if (key == "ref" && (seen[key] > 8 || length(value) > 300)) bad()
      field[key] = value; header = header $0 "\n"
    }
    END {
      split("exec-memory id scope title status labels revision created created_by updated updated_by archived_at superseded_by", required, " ")
      for (i in required) if (!seen[required[i]]) bad()
      if (!closed || open || field["exec-memory"] != "2" || field["scope"] != scope) bad()
      if (field["status"] !~ /^(active|archived|superseded)$/) bad()
      if (!length(field["title"]) || length(field["title"]) > 80 || length(field["applies_when"]) > 200) bad()
      if (field["revision"] !~ /^[1-9][0-9]*$/ || field["revision"] + 0 > 4294967295) bad()
      uuid = field["id"]; sub(/^mem_/, "", uuid); n = split(uuid, part, "-")
      if (field["id"] !~ /^mem_[0-9a-f-]+$/ || n != 5 || length(part[1]) != 8 || length(part[2]) != 4 || length(part[3]) != 4 || length(part[4]) != 4 || length(part[5]) != 12) bad()
      suffix = "-" part[1] ".md"
      if (substr(name, length(name) - length(suffix) + 1) != suffix) bad()
      labels = field["labels"]; count = split(labels, label, " ")
      if (count > 4) bad()
      for (i in label) if (label[i] !~ /^[a-z0-9][a-z0-9-]*$/ || length(label[i]) > 32) bad()
      for (i = 1; i <= 2; i++) {
        time = field[i == 1 ? "created" : "updated"]
        if (!valid_time(time)) bad()
        actor = field[i == 1 ? "created_by" : "updated_by"]
        if (actor !~ /^(user|agent|agent:[a-z0-9_]+)$/) bad()
      }
      if (field["archived_at"] != "" && !valid_time(field["archived_at"])) bad()
      if (field["status"] == "archived" && field["archived_at"] == "") bad()
      if (field["status"] == "superseded" && field["superseded_by"] == "") bad()
      if (invalid) exit 2
      printf "---\n%s---\n", header
    }
  ' "$1"
}

memory_pick() {
  [ -d "$LANE" ] && [ ! -L "$LANE" ] || return 2
  case "$LANE_SCOPE" in project|personal) ;; *) return 2 ;; esac
  for file in "$LANE"/*.md; do
    [ -e "$file" ] || continue
    [ "${file##*/}" != MEMORY.md ] && [ ! -L "$file" ] || continue
    header=$(note_header "$file" "$LANE_SCOPE") || {
      printf '%s\n' 'Skipped uncertain note; use memory_overview or memory_retrieve.' >&2
      continue
    }
    printf '%s\n' "$header" | rg -q -- "^status: $1$" || continue
    printf '%s\n' "$header" | rg -q -- "$2" || continue
    if [ -n "${3-}" ]; then
      rg -il -- "$3" "$file"
    else
      printf '%s\n' "$file"
    fi
  done
}
```

Metadata predicates inspect only the first frontmatter. A body's fenced `status: active`, id or labels cannot select an archived or superseded note. Links and `MEMORY.md` are skipped. No-match lists are empty and no command reads stdin as a substitute for an empty file list.
For personal notes, set `LANE="$PERSONAL"` and `LANE_SCOPE=personal`, then use the same recipes.

List active note files:

```sh
memory_pick active '^id:'
```

List archived filenames to skip, without searching their bodies:

```sh
memory_pick archived '^id:'
```

By an exact label, keeping `build-tools` separate from `build`:

```sh
memory_pick active '^labels: (.+ )?build( .+)?$'
```

By an exact id:

```sh
memory_pick active '^id: mem_ea2db427-d086-4870-abc6-725251e8a263$'
```

Text in selected active notes only:

```sh
memory_pick active '^id:' 'script edit'
```

By the situation it applies to:

```sh
memory_pick active '^applies_when:.*package\.json'
```

Updated this month:

```sh
memory_pick active '^updated: 2026-10'
```

Notes referencing a file:

```sh
memory_pick active '^ref: .*package\.json'
```

Inspect one validated first header (a filename with spaces stays quoted):

```sh
note_header "$LANE/build script-rule-ea2db427.md" "$LANE_SCOPE"
```

Use `memory_retrieve` with `detail: "full"` to read a note and get its id, digest and token. Use the Console for combined content and non-content history.
