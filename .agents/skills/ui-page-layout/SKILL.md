---
name: ui-page-layout
description: Page structure for Exec desktop UI - scroll regions, content columns, window shell, rails, and the Settings page. Use when building a new screen or changing how a page lays out and scrolls.
---

# Page Layout

## Console shell

- Window chrome: `ConsoleTitleBar`, `h-9`, `fixed z-[80]`, `bg-sidebar/95 backdrop-blur-xl`.
- Left rail (sidebar), center panes, right panel. Rails share width limits from `components/layout/rail-width.ts`: default 260, min 220, max 420.
- Layout composition: `apps/desktop/ui/app/console/`.
- See `ui-workspace-shell` for tabs and panes.

## Scrolling page (Loops reference)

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

- Full-window page: `fixed inset-0 z-[70] pt-9` under the chrome, workspace stays mounted beneath.
- Vertical navigation rail in `SettingsPage.tsx`. Sections render in a left-aligned 720px column, never centered.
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
