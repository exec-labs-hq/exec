---
name: ui-page-layout
description: Page structure for Exec desktop UI - scroll regions, content columns, window shell, rails, and the Settings page. Use when building a new screen or changing how a page lays out and scrolls.
---

# Page Layout

## Console shell

- Top chrome (`h-9`, 36px): `ConsoleTitleBar` (`fixed z-[80]`, `bg-sidebar/95 backdrop-blur-xl`) and `<TopChromeRow>` (`WorkspaceTabStripFrame` and `PersonalBotHeader`, sharing `h-9` and `useWindowDragInteractions`).
- Left rail (sidebar), center `<main>`, right panel. Rails use dynamic per-rail CSS width budgets from `components/layout/rail-width.ts`: sidebar default 280 (`52px` when collapsed), right panel default 300, min 220, max 420. Viewports narrower than `980px` hide `FilesPanelToggle`.
- Layout composition: `apps/desktop/ui/app/console/`.
- See `ui-workspace-shell` for tabs, drag regions, and panes.

## Scrolling page

Use `PageScreen` from `components/layout/PageSurface.tsx` for the scrolling surface.

```tsx
<div className="h-full min-h-0 overflow-auto bg-background">
  <div className="flex min-h-full flex-col pb-14 pt-10">
    <div className="mx-auto w-full max-w-[920px] px-8">...</div>
  </div>
</div>
```

- The page scrolls, not the window. `h-full min-h-0 overflow-auto` on the outer wrapper is required in flex parents.
- Column: `mx-auto w-full max-w-[920px] px-8` (`COLUMN`) or `max-w-[880px]` (`NARROW_COLUMN`).
- Vertical rhythm: `pt-10`, `pb-14`, sections separated by `space-y-5` or `mt-6`.

## Settings page

- `SettingsOverlay` fills `<main>` (`absolute inset-0 z-[70] bg-background`), keeping the workspace mounted beneath it.
- Sections render inside a centered `mx-auto w-full max-w-[880px] px-8 pb-10` column (with `data-settings-fill` opt-out for full-bleed views like Archive, and row descriptions capped at `max-w-[560px]`).
- Section navigation replaces the sidebar body (`SidebarSettingsBody` + `SettingsNavigation`, reusing `RailButton` + `Tooltip` when collapsed), while keeping the shared `#sidebar-voice-dock` and `Account` footer. Standalone `notifications` (`route === 'notifications'`) stays a workspace route with the workspace sidebar mounted.
- Compose from `ui-settings-page` primitives.

## Regions

- Every flex child that should truncate or scroll has `min-w-0` or `min-h-0`.
- One scroll container per region. No nested page scrolls.
- Sticky bars use `sticky top-0 z-10 bg-background` and `shadow-panel` only when content scrolls under.
- Splits use Astryx `Resizable`.
- Responsive: collapse with `sm:` and `md:` utilities, hide secondary columns with `hidden md:block`.

## Rules

- Never hardcode pixel heights for full pages. Use `h-full min-h-0`.
- Never center app content horizontally beyond the column rule above, except hero empty states.
- Keep screens in `features/<name>/screens/`, pieces in `components/`, hooks in `runtime/` (see `desktop-architecture`).
- Each file under 300 lines.
