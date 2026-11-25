---
name: ui-workspace-shell
description: Workspace chrome in Exec desktop - title bar, left rail, tab strip, panes, right panel, detached windows, native pages. Use when touching navigation chrome or pane layout.
---

# Workspace Shell

Location: `features/workspace/` and `app/console/`.

| Area | Files |
|---|---|
| Title bar and top chrome | `app/console/shell/ConsoleTitleBar.tsx` (`h-9`, `z-[80]`, back, forward, sidebar toggle with tooltips; mode is `#root[data-titlebar]` set by `useConsoleGridChrome`) and `<TopChromeRow>` (`WorkspaceTabStripFrame` and `PersonalBotHeader` sharing `h-9` + `useWindowDragInteractions`) |
| Account menu | `navigation/sidebar/SidebarAccountButton.tsx` (open rail) and `SidebarCollapsedAccount.tsx` (`52px` collapsed rail), actions from `model/account-actions.ts` |
| Sidebar actions and Settings | `navigation/sidebar/SidebarPrimaryActions.tsx` (`Inbox` -> standalone `notifications` route) and `SidebarSettingsBody.tsx` (`Back to app` + `SettingsNavigation`) |
| Panel toggles | `app/console/shell/TabStripToggles.tsx` (`FilesPanelToggle`, hidden below `980px` viewport width) |
| Left rail | `workspace/rail/*`, widths and dynamic per-rail CSS width budgets from `components/layout/rail-width.ts` |
| Tab strip | `workspace/tabs/WorkspaceTabStrip*.tsx`, `WorkspaceTabItem.tsx`, `WorkspaceTabTitleEditor.tsx`, `create-menu/`, `context-menu/` |
| Right panel | `workspace/right-panel/` (Changes, Files, Sessions) |
| Detached windows | `components/standalone-window/`, `workspace/detach/` |
| Native pages | `components/native-page/` (bounds and freeze) |

## Rules

- Rail rows are normal rows (`interactive-surface`, `rounded-sm`), icons `xsm`, labels `type-caption`. The account row is a rail row, not Clerk's `UserButton`.
- Rails share min 220 and max 420, resize through `beginRailResize`, and publish dynamic per-rail CSS width budgets so `<main>` never starves (`RAIL_WIDTH`: sidebar default 280, collapsed `52px`, right panel default 300). Viewports narrower than `980px` hide `FilesPanelToggle`.
- The top row is flush (`h-9`, 36px): `<TopChromeRow>` (`WorkspaceTabStripFrame` and `PersonalBotHeader`) shares `h-9` and `useWindowDragInteractions` with `ConsoleTitleBar`. The main pane has no card, margin, or radius; each rail draws its own 1px `--border` hairline on the edge facing the pane.
- Title bar modes (`data-titlebar`): `compact` (workspace tabs own the row, the bar spans the sidebar column only), `sidebar` (no tabs, sidebar open, pages start flush in `<main>`), `full` (task chat whose title bar carries the toggle, or collapsed sidebar with no tabs). In `data-titlebar='sidebar'`, `<main>` handles window drag and double-click zoom in its top 36px band via `useWindowDragInteractions` on non-interactive targets.
- Open sidebar: the sidebar toggle is pinned to the sidebar's top-right. Collapsed: it sits beside the traffic lights ahead of Back and Forward, and the row gets a hairline that matches the tab strip.
- Right panel toggle: in the panel header when open, at the end of the tab strip next to "+" when closed, and hidden below `980px`. Never show two toggles at once. Split panes take an `edge` so only the leftmost strip clears the traffic lights and only the rightmost carries the toggle.
- A bot chat carries its sidebar toggle in `PersonalBotHeader` (title bar stays over the sidebar column). Only editor or viewer-replaced chats keep it in the title bar.
- Columns run flush to the bottom window edge with no bottom bar. App-level controls live in the sidebar: `Inbox` in `SidebarPrimaryActions` (with unread count badge) opens the standalone workspace `notifications` route (`route === 'notifications'`, keeping the workspace sidebar mounted with `inboxActive === true`, while `settings:notifications` remains the Settings Notifications tab), and the Account `PopoverMenu` at the sidebar's foot holds Settings, Usage, Voice, Dark mode, Keep awake, Agent memory, and `ResourceSummary`. Add new app-level controls in `buildAccountActions`, not as new chrome.
- A preference row (switch or cycling value) keeps the menu open so the result is visible. A destination row closes it.
- Both `SidebarAccountButton` (open rail) and `SidebarCollapsedAccount` (`52px` collapsed rail) open the portaled Account `PopoverMenu` (`ownerDocument.body`, `z-[90]`) directly in 1 click without expanding the sidebar.
- Settings (`SettingsOverlay`, `absolute inset-0 z-[70] bg-background` inside `<main>`) swaps the sidebar body to `SidebarSettingsBody` (`Back to app` as the first row plus `SettingsNavigation` with `RailButton` + `Tooltip` when collapsed; Escape also closes), while sharing `#sidebar-voice-dock` and the `Account` footer across both modes.
- The keep-awake hold is owned by the shell (`useKeepAwake` in `ConsoleShellRegion`), never by the menu, so it outlives the menu being closed or the sidebar collapsed.
- Tab create and context menus use `PopoverMenu` (`ui-menu`), portaled to `ownerDocument.body` at `z-[90]` to `z-[95]`.
- Tab titles edit inline with `WorkspaceTabTitleEditor`. Escape cancels, Enter commits.
- Titles truncate, close buttons are `IconAction`-style, selected tab uses `aria-selected` so no wash.
- Native pages (browser, computer) must freeze when an overlay covers them (`useNativePageFreeze`) and track bounds (`useNativePageBounds`).
- Panels never own global z-index values outside the ladder in `ui-layers-z-index`.
- Tab and pane state is live ownership. Never evict it with a count or LRU cap (see `memory-optimization`).
