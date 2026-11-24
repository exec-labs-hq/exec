---
name: ui-list-row
description: How lists, indexes, and feeds are built in Exec desktop UI - rows edge to edge inside one group with hairlines, whole-row open targets, trailing chevrons. Use whenever you render repeated items.
---

# List Rows

## Structure

One grouped surface (`ui-card`), rows inside, hairlines between rows.

```tsx
<LoopCardGroup title="Runs">
  {runs.map((run) => <LoopRunHistoryRow key={run.id} run={run} onOpenRun={open} />)}
</LoopCardGroup>
```

Use `divide-rows` (from `styles/rows.css`) for the hairlines.
It skips Astryx's hidden `role="tooltip"` siblings, so the last real row never grows a double border.
Do not use `divide-y` where rows contain tooltips.
`LoopsIndexTable` still uses `divide-y`, so prefer `divide-rows` for new code.

## Standard row anatomy

```
[icon tile] [ title (truncate) / meta pills ]  [ time ]  [ chevron ]
```

- Icon tile: `size-8 rounded-sm border border-border/60 bg-muted/50 text-muted-foreground`.
- Title: `type-caption font-semibold text-foreground truncate`.
- Meta line: `mt-1.5 flex flex-wrap items-center gap-1.5` with `StatePill` and meta pills (`ui-badge-pill`).
- Time: `shrink-0 type-hint normal-case tracking-normal tabular-nums text-muted-foreground` inside `<time dateTime>`.
- Chevron: `ChevronRightGlyph xsm`, `transition-transform duration-(--duration-fast) group-hover:translate-x-0.5 group-hover:text-foreground`.
- Padding `px-4 py-3`, gap `gap-3`.

## Interactivity

- Whole row opens: render the row as a `button` or link with `group w-full text-left outline-none interactive-surface` and the focus classes `focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring`.
- Row with secondary actions: stretch the main button `after:absolute after:inset-0`, lift actions with `relative z-10` (`NotificationRow`).
- Do not expand rows inline to reveal details. Open the item (the Run history row moved from accordion to open-on-click).
- A non-interactive row has no hover.

## Header row (when columns exist)

`flex items-center gap-3 bg-muted/20 px-4 py-2.5 text-[11.5px] font-medium text-muted-foreground`.
If the data is truly tabular with sort, selection, or many columns use `ui-table`.

## States

- Resolved or inactive: mute text only (`text-muted-foreground`), never fade controls.
- Unread: `font-semibold` title instead of `font-medium`.
- Empty list: a quiet centered sentence `px-4 py-10 text-center text-[12.5px] text-muted-foreground`, or `ui-empty-state` for a whole surface.
- Loading: matching skeleton rows (`ui-loading`).

## Long lists

Paginate or virtualize. Never render unbounded rows. Bound payloads before allocating.
Compact lists in menus use `quiet-scrollbar`.
