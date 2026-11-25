---
name: ui-tabs
description: Underlined view tabs in Exec desktop UI (LoopRunTabs pattern) and how they differ from segmented controls and the workspace tab strip. Use when a page switches between peer views.
---

# Tabs

## Underlined view tabs

`features/loops/components/LoopRunTabs.tsx` and `features/settings/primitives/components/SettingsTabs.tsx` are the references.
Memory uses the same underlined bar for Memory, Preview, Trajectories.

```
wrapper:  w-full overflow-x-auto
tablist:  flex w-max min-w-full items-center gap-6 border-b border-border   role="tablist"
tab:      -mb-px inline-flex items-center gap-2 border-b-2 px-1 pb-3 pt-1 text-sm font-medium
selected: border-primary text-foreground
idle:     border-transparent text-muted-foreground hover:text-foreground
```

- Tab content: icon (`xsm`), label, optional count badge.
- Count badge: `inline-flex min-w-4 rounded-pill px-1 py-0.5 type-micro tabular-nums`, `bg-muted text-muted-foreground`, or `bg-warning/15 text-warning` when `urgent` (work waiting on the person). Cap at `99+`.
- Contract: `role="tab"`, `aria-selected`, `aria-controls={panelId}`, `id`, roving `tabIndex`, Arrow, Home, End.
- The panel carries `role="tabpanel"` and `aria-labelledby`.

## Which switcher?

| Need | Use |
|---|---|
| Peer views of one page, underline | Tabs (this skill): `LoopRunTabs` and `SettingsTabs` |
| 2-3 options that change a setting, mode, or compact panel view | `ui-segmented-control` (`SourceControlTabs` is a 3-way segmented panel switcher for Changes, Pull request, and History; see `ui-source-control-surfaces`) |
| Open documents, sessions, panes | Workspace tab strip (`ui-workspace-shell`) |
| Filter a list | Pill (`ui-segmented-control`) |

## Rules

- Never nest tabs inside tabs.
- Keep labels one or two words.
- Tabs scroll horizontally on overflow, they do not wrap.
- Do not add hover wash to the tab. Color change only.
