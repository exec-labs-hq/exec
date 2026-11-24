---
name: ui-button
description: How buttons look and which button component to use in Exec desktop UI - Astryx Button, SettingsButton, source-control Action, variants, sizes, loading and danger. Use whenever you add a text button or a primary action.
---

# Buttons

## Pick the component

| Context | Component |
|---|---|
| Dialogs, page toolbars, empty states, general UI | Astryx `Button` from `@astryxdesign/core/Button` |
| Settings sections | `SettingsButton` (`features/settings/primitives`) |
| Source control panes (24px IDE density) | `Action` in `source-control/components/SourceControlControls.tsx` |
| Icon only | `ui-icon-button` |

Run `npx astryx component Button --cwd apps/desktop` before using unfamiliar props.

## Astryx Button

```tsx
<Button label="Cancel" variant="secondary" size="sm" onClick={onCancel} isDisabled={busy} />
<Button type="submit" label="Import" variant="primary" size="sm" isDisabled={!canImport} isLoading={busy} />
<Button label="Previous Run" variant="ghost" size="sm" isIconOnly icon={<Icon icon={ChevronLeftGlyph} size="xsm" color="inherit" />} />
```

- Props are `label`, `variant`, `size`, `icon`, `isIconOnly`, `isDisabled`, `isLoading`, `onClick`, `type`.
- `size="sm"` is the default choice in this app.
- Variants in use: `primary`, `secondary`, `ghost`.
- Use `data-autofocus` on the safe default in a dialog.

## Hierarchy

One `primary` per surface.
`secondary` for everything else that matters.
`ghost` for tertiary, back, cancel in tight toolbars.
A destructive confirm uses the danger path of `AlertDialog` (`ui-confirm-dialog`) or `SettingsButton variant="danger"`.

## SettingsButton variants

| Variant | Look |
|---|---|
| `secondary` | `border-border bg-card text-foreground interactive-surface` |
| `primary` | `border-primary/50 bg-primary text-primary-foreground hover:opacity-90` |
| `quiet` | `border-border bg-card/40 text-muted-foreground` |
| `danger` | `border-border bg-card text-danger`, border turns destructive on hover |

Base: `inline-flex h-7 gap-1.5 rounded-sm px-2.5 type-button`.
Pass `busy` and `busyLabel` for the pending state. It renders `LoadingIndicator`.

## Source-control Action

24px high, `rounded-compact-control`, variants `secondary`, `primary`, `ghost`, `destructive`, plus `danger` boolean for red text.
Also `fullWidth`, optional leading `icon`.
Children must be a string.

## Rules

- Label is a verb (`ui-copy-voice`).
- Disabled and loading both block clicks. Loading shows a spinner, never changes width by more than the spinner.
- Never build a button from `div`. Never style an `<a>` as a button.
- Never add a raw hex or custom radius. Radius is `rounded-sm` (or `rounded-compact-control` in 24px density).
- Never nest buttons.
- Button groups use `gap-1.5` to `gap-2`, primary on the right in dialogs.
- No full-width primary buttons in compact panes except inside a hero empty state action.
