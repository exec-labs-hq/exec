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
| `z-[70]` | Settings page (`fixed inset-0 pt-9`). |
| `z-[80]` | Window chrome: console title bar, standalone window frame, anchored popovers (`AnchoredPopover`). |
| `z-[90]` | `PopoverMenu`, portal menus, project flow overlays and toasts. |
| `z-[91]`, `z-[95]` | A menu opened from inside another menu or overlay. |
| `z-[100]` | Full-window fallbacks: console fallback, core recovery overlay. |

Do not invent another value.
Pick the closest rung, and justify any new rung in a code comment and here.

## Rules

- Menus and popovers portal to `document.body` (`createPortal`) so they escape `overflow-hidden`.
- Clamp to the viewport with an 8px margin (`PopoverMenu`, `AnchoredPopover`).
- Dismiss on outside pointerdown, Escape, and window resize.
- Drawer is not portaled. It fills its nearest positioned ancestor (`relative`), so the parent pane must be positioned.
- Settings stays mounted under the chrome. The workspace stays mounted beneath it.
- Overlays never use raw colors for scrims. Use `bg-background/60`.
- Native pages (browser, computer) are frozen when an overlay covers them (`components/native-page`).

## Chrome safe area

The title bar is `h-9`.
Full-window pages add `pt-9`.
