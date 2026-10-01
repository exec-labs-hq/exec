# P2: Memory project picker has indistinguishable choices

**Observed:** The Memory project dropdown contained six separate entries labeled `Unnamed project`. A person cannot tell which one to select; keyboard search has the same ambiguity.

**Expected:** Every project choice has a stable distinguishing detail, such as repository path/name or a shortened project ID, including accessible text and search terms. Do not invent a name when data is missing.

**Inspect:** `apps/desktop/ui/features/memory/components/ProjectSwitcher.tsx` maps `ProjectSummary.display_name` directly; `model/types.ts` `ProjectSummary` has only ID/name/counts; `model/project-groups.ts` falls back to `Unnamed project`. Trace `memory_project_list` for missing names/metadata.

**Acceptance:** Fixture with six identical/blank names yields six distinguishable choices; selection still targets the correct project ID and works by mouse and keyboard.
