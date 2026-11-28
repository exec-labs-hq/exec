---
name: ui-layers-z-index
description: The z-index ladder and overlay placement rules for Exec desktop UI. Use when adding anything that floats, overlays, is fixed or absolute, or when a popover appears under something.
---

# Layers and Z-Index

## Ladder in use

| z | What |
|---|---|
| `z-10` | In-flow raised bits: stretched row targets, sticky headers, controls above a row overlay. |
| `z-20` | `SideDrawer` (absolute, inside a positioned ancestor). |
| `z-30` to `z-50` | Local pane overlays and small popups inside a feature. |
| `z-[70]` | `SettingsOverlay` (`absolute inset-0 bg-background` inside `<main>`). |
| `z-[80]` | Window chrome (`ConsoleTitleBar`, standalone window frame) and `AnchoredPopover` (`z-[80]` default, or `z-[95]` when nested inside a `z-[90]` menu). |
| `z-[90]` | `PopoverMenu` (portaled to `ownerDocument.body`), project flow overlays, and toasts (`ToastViewport` at `bottomEnd`). |
| `z-[91]`, `z-[95]` | A submenu or nested `AnchoredPopover` opened from inside a `z-[90]` menu or overlay (for example `ResourceSummary` inside `SidebarAccountButton`). |
| `z-[100]` | Full-window fallbacks: console fallback, core recovery overlay. |

Do not invent another value.
Pick the closest rung, and justify any new rung in a code comment and here.

## Rules

- Menus and popovers portal to `ownerDocument.body` (`createPortal`) so they escape `overflow-hidden` and stay aligned to the owning document.
- Clamp to the viewport with an 8px margin (`PopoverMenu`, `AnchoredPopover`).
- Dismiss on outside pointerdown, Escape, and window resize.
- Drawer is not portaled. It fills its nearest positioned ancestor (`relative`), so the parent pane must be positioned.
- `SettingsOverlay` stays scoped inside `<main>` (`absolute inset-0 z-[70] bg-background`) below the top chrome row, with the workspace mounted beneath it.
- Overlays never use raw colors for scrims. Use `bg-background/60`.
- Native pages (browser, computer) are frozen when an overlay covers them (`components/native-page`).

## Chrome safe area

The top chrome row is `h-9` (36px).
Full-window overlays add `pt-9`; `<main>`-scoped overlays such as `SettingsOverlay` sit below the top chrome row inside `<main>`.
