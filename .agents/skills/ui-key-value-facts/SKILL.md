---
name: ui-key-value-facts
description: Label and value facts, definition grids, and read-only detail blocks in Exec desktop UI. Use for metadata such as run details or plan facts.
---

# Key-Value Facts

`Fact` in `features/loops/components/LoopSurfaceState.tsx`:

```tsx
<Fact label="Started">{formatClock(run.startedAtMs)}</Fact>
```

- Label `text-[11.5px] font-medium text-muted-foreground` (`SECTION_LABEL`).
- Value `mt-1 truncate text-[12.5px] text-foreground`.
- Wrapper `min-w-0` so it truncates.

## Layout

- Fact grids: `grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-4`, inside a grouped surface with `p-4`.
- In Settings use `SettingsRow` (title left, value or control right) instead.
- Chips for several short values: `SettingsTokenList` or meta pills.
- Separator between inline facts: `Dot` (`/` in `text-muted-foreground/30`).

## Rules

- Mono for ids, paths, hashes (`font-mono`, `type-mono`).
- Times via formatters, `tabular-nums`.
- Missing value shows a muted `-` or is omitted. Never show `undefined` or `null`.
- Read-only. If editable, it is a form row (`ui-text-input`).
