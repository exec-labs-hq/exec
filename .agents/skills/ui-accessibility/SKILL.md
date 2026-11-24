---
name: ui-accessibility
description: Keyboard, focus, ARIA, and reduced-motion rules every Exec desktop UI component must meet. Use whenever building or reviewing an interactive component, overlay, list, or status message.
---

# Accessibility

Accessibility is part of the visual contract, not a later pass.

## Controls

- Real `<button type="button">`, never a clickable `div`.
- Icon-only controls have `aria-label`.
- Visible focus ring (`ui-motion-interaction`).
- Disabled state uses `disabled`, not just styling.
- Busy state: `aria-busy` and a disabled control.

## Roles that Exec already uses

| Pattern | Contract |
|---|---|
| Tabs | `role="tablist"`, `role="tab"`, `aria-selected`, `aria-controls`, roving `tabIndex`, Arrow, Home, End keys (`LoopRunTabs`). |
| Segmented 2-3 choice | `role="radiogroup"` with `role="radio"` and `aria-checked` (`SettingsSegmented`). |
| Disclosure | Button with `aria-expanded` and `aria-controls`, panel `hidden` when closed so editors stay mounted (`PanelDisclosure`). |
| Menu | `role="menu"`, items `role="menuitem"` or `menuitemradio`, Arrow, Home, End, Escape, focus first or checked item, restore focus to trigger (`PopoverMenu`). |
| Drawer, modal, popover | `role="dialog"`, `aria-label`, Escape closes, Tab loops inside (drawer), focus returns on close. |
| Error | `role="alert"` (`ErrorNotice`). |
| Loading | `role="status"` with an `sr-only` label (skeletons), or Spinner `aria-label`. |
| Navigation group | `<nav aria-label="Runs">`. |
| Group of rows | `<section aria-label="...">` or list semantics (`ul` and `li`). |

## Focus management

- Put `data-autofocus="true"` on the element that should take focus when a Modal or SideDrawer opens.
- Return focus to the trigger on close.
- Do not trap focus in non-modal popovers.

## Whole-row targets

The row button stretches with `after:absolute after:inset-0`, secondary controls sit above with `relative z-10` (`NotificationRow`).
Never nest a button inside a button.

## Color is never the only signal

A status needs a word or icon, not just a dot color.
Resolved or inactive rows mute text, not controls.

## Motion

Use the duration tokens so `prefers-reduced-motion` is honored.
JS timers for exit animation must read `matchMedia('(prefers-reduced-motion: reduce)')` and use 0ms (`SideDrawer`).

## High contrast

`interactive-surface` and `interactive-card` already add a forced-colors outline.
Do not remove it.

## Check

Tab through the new UI with the keyboard only.
Every control must be reachable, visibly focused, and operable with Enter or Space.
