---
name: ui-text-input
description: Text fields, textareas, search inputs, and form field layout in Exec desktop UI. Use when adding any input or form.
---

# Text Inputs

## Pick the component

| Context | Component |
|---|---|
| Dialog and page forms | Astryx `TextInput`, `TextArea` |
| Settings | `SettingsInput` and `SettingsField` |
| Source control | `fieldClass`, `compactInputClass` in `SourceControlControls.tsx` |

## Astryx TextInput

```tsx
<TextInput label="Repository name" value={name} onChange={setName}
  description="Creates a new folder and Git repository" placeholder="my-app"
  hasAutoFocus isRequired
  status={error ? { type: 'error', message: error } : undefined} />
```

- Props are `label`, `isLabelHidden`, `value`, `onChange(value)`, `description`, `placeholder`, `hasAutoFocus`, `isRequired`, `status`.
- A search box hides its label with `isLabelHidden` but keeps it for assistive tech.
- Field errors use the `status` prop, not a separate red paragraph.
- Stack fields with `VStack` and `gap`. Pair a field and a Browse button with `HStack gap={2} vAlign="end"`.

## SettingsInput

`h-7 w-full min-w-0 rounded-sm border border-border bg-card px-2`, text `type-caption`, or `type-transcript font-mono` when `mono` (paths, commands, keys).
Focus: neutral `focus:border-border-strong` (`focus-within:border-border-strong` on composite wrappers).
Use inside `SettingsField` (stacked label above) or as a `SettingsRow` control.

## Source-control fields

`rounded-compact-control border border-border bg-background px-2 text-xs`, neutral focus `focus:border-border-strong` (`focus-within:border-border-strong` on composite wrappers), disabled `opacity-45`.
`h-7` for single line (`compactInputClass`).

## Rules

- Every input has a visible or programmatic label.
- Placeholders are examples, never the label.
- Validate on submit or blur, not on every keystroke, unless it is a search filter.
- Clear the error as soon as the value changes.
- `spellCheck={false}` for paths, commands, keys.
- Password and secret fields use `type="password"` and never echo values into logs or errors.
- Keep inputs controlled and report the value, not the event, through `onChange`.

## Prompt composers (Home, Docked, and compact)

- Focus is neutral across all text inputs and composers, never a primary accent focus border.
- Home, Docked, and compact prompt composers use `border-border` at rest and transition to `focus-within:border-(--composer-focus-border)` on focus (`rgb(255 255 255 / 22%)` dark, `rgb(27 25 23 / 30%)` light), with `shadow-home-composer` and `--home-composer-focus-shadow` on the Home composer.
- The `primary` border token is reserved strictly for `dragOver` file drop-target feedback while dragging files over a composer.
