---
name: ui-select
description: Dropdown selects and pickers in Exec desktop UI - Astryx Selector and CompactSelect. Use when the user chooses one value from a list.
---

# Select and Pickers

## Pick the component

| Context | Component |
|---|---|
| General forms, toolbars | Astryx `Selector` |
| Source control and dense IDE panes | `CompactSelect` (24px) |
| 2 or 3 visible choices | `ui-segmented-control`, not a select |
| Action list, not a value | `ui-menu` |

## Selector

```tsx
<Selector label="Repository" isLabelHidden size="sm"
  value={repositoryId ?? ''} onChange={setRepositoryId}
  options={repositories.map((r) => ({ value: r.id, label: r.name }))} />
```

Add `placeholder` when no value is chosen.
Keep `label` even when hidden.

## CompactSelect

`apps/desktop/ui/features/workspace/source-control/components/CompactSelect.tsx`
Props: `ariaLabel`, `value`, `options`, `disabled`, `onChange`.
Opening focuses the selected option, Escape closes and restores focus to the trigger.
Checked option shows `CheckGlyph`, trigger shows `ChevronDownGlyph`.

## Rules

- 5 or more options, or dynamic options: select. 2-3 fixed options: segmented.
- Option labels are nouns, sentence case, no truncation surprises (truncate with title).
- Keep the selected value visible on the trigger.
- Long lists in a menu get `quiet-scrollbar` and `max-h-[calc(100vh-16px)]`.
- If a project or repository picker needs search, use a `TextInput` above the list inside a popover (`PullRequestPicker`).
