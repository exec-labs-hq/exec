---
name: ui-workspace-shell
description: Workspace chrome in Exec desktop - title bar, left rail, tab strip, panes, right panel, detached windows, native pages. Use when touching navigation chrome or pane layout.
---

# Workspace Shell

Location: `features/workspace/` and `app/console/`.

| Area | Files |
|---|---|
| Title bar | `app/console/shell/ConsoleTitleBar.tsx` (`h-9`, `z-[80]`, back, forward, sidebar toggle with tooltips) |
| Left rail | `workspace/rail/*`, widths from `components/layout/rail-width.ts` |
| Tab strip | `workspace/tabs/WorkspaceTabStrip*.tsx`, `WorkspaceTabItem.tsx`, `WorkspaceTabTitleEditor.tsx`, `create-menu/`, `context-menu/` |
| Right panel | `workspace/right-panel/` (Changes, Files, Sessions) |
| Detached windows | `components/standalone-window/`, `workspace/detach/` |
| Native pages | `components/native-page/` (bounds and freeze) |

## Rules

- Rail rows are normal rows (`interactive-surface`, `rounded-sm`), icons `xsm`, labels `type-caption`. The account row is a rail row, not Clerk's `UserButton`.
- Rails share min 220, default 260, max 420 and resize through `beginRailResize`.
- Tab create and context menus use `PopoverMenu` (`ui-menu`), z `[90]` to `[95]`.
- Tab titles edit inline with `WorkspaceTabTitleEditor`. Escape cancels, Enter commits.
- Titles truncate, close buttons are `IconAction`-style, selected tab uses `aria-selected` so no wash.
- Native pages (browser, computer) must freeze when an overlay covers them (`useNativePageFreeze`) and track bounds (`useNativePageBounds`).
- Panels never own global z-index values outside the ladder in `ui-layers-z-index`.
- Tab and pane state is live ownership. Never evict it with a count or LRU cap (see `memory-optimization`).
