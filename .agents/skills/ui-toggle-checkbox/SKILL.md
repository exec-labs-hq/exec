---
name: ui-toggle-checkbox
description: Switches, checkboxes, and radio choices in Exec desktop UI. Use for any on/off setting or multi-select.
---

# Toggles, Checkboxes, Radios

## Switch (on or off, applies immediately)

Astryx `Switch`.

```tsx
<Switch label="Enable voice" isLabelHidden ... />
<Switch label={kind.label} description={kind.description} labelPosition="start" labelSpacing="spread" ... />
```

- Inside a `SettingsRow`, put the Switch in `control` and hide its label (the row already names it).
- In a dialog list, show the label and description, `labelPosition="start"` with `labelSpacing="spread"` so switches align at the right edge.
- A switch takes effect at once. If the change needs Save, use a checkbox.

## Checkbox (part of a form or a selection)

- Native checkbox styling uses `rounded-compact-control border-border text-primary focus:ring-ring`.
- Table selection uses the Astryx `Table` selection plugin (`ui-table`).
- Group related checkboxes in a `fieldset` with a `legend` (visually hidden if redundant).

## Radio choice cards

Used for template pickers.
Container `role="radiogroup"` with `aria-label`.
Each item is a `button role="radio" aria-checked`.
Selected: `border-foreground/40 bg-muted`.
Unselected: `interactive-card border-border`.
Shape: `rounded-card border px-3 py-2.5`.

## Rules

- Never use a switch for an action. Actions are buttons.
- A feature not available yet is a `SettingsRow` sentence, not a disabled switch.
- Selected state must be exposed via aria so `interactive-*` utilities skip the wash.
