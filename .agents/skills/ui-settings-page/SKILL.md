---
name: ui-settings-page
description: Building Settings sections from the shared primitives in features/settings/primitives. Use for any Settings pane, row, field, status, or empty state.
---

# Settings Sections

Import only from `features/settings/primitives/public.ts`.
Never hand-roll a settings header, row, field, button, status pill, or empty state.

| Primitive | Use |
|---|---|
| `SettingsHeader` | Section identity: icon tile or `leading`, `type-display` title, one-line description, `actions`. |
| `SettingsGroup` | Labelled band of rows (`title`, `note`, `action`). Draws the card and `divide-rows`. |
| `SettingsRow` | Title, optional description and hint on the left, `control` right, `children` for an inline editor, `leading` for a badge. |
| `SettingsField` | Stacked label and full-width input for long values. |
| `SettingsInput` | 28px input, `mono` for paths and keys. |
| `SettingsSelect` | Select control. |
| `SettingsSegmented` | 2-3 choices as a radiogroup. |
| `SettingsButton` | `secondary`, `primary`, `quiet`, `danger`, with `busy`. |
| `SettingsStatus` | Read-only pill: `success`, `attention`, `neutral`, `danger`. |
| `SettingsTabs` | Underlined peer-view tabs inside a multi-view section. |
| `SettingsTokenList` | Read-only fact chips. |
| `SettingsEmpty`, `SettingsError` | Empty band and announced failure. |

```tsx
<SettingsHeader title="Voice" description="Choose how Exec listens." icon={MicGlyph} />
<SettingsGroup title="Input">
  <SettingsRow title="Enable voice" description="Listen for the wake phrase."
    control={<Switch label="Enable voice" isLabelHidden .../>} />
  <SettingsField id="mic" label="Microphone"><SettingsSelect .../></SettingsField>
</SettingsGroup>
```

## Rules

- Primitives are presentational. No IPC, routing, or domain models inside them.
- `SettingsOverlay` (`absolute inset-0 z-[70] bg-background` inside `<main>`) renders sections in a centered `mx-auto w-full max-w-[880px] px-8 pb-10` column, with `data-settings-fill` opt-out (`max-w-none h-full flex flex-col`) for full-bleed views like Archive. Row descriptions cap at `max-w-[560px]`.
- Navigation lives in the main sidebar (`SidebarSettingsBody` + `SettingsNavigation`, reusing `RailButton` + `Tooltip` when collapsed, and sharing `#sidebar-voice-dock` and the `Account` footer with the workspace sidebar), not inside the page. A new section is one entry in `SettingsNavigation`'s `TABS` plus a route in `features/settings/model/routes.ts`.
- Loading: `SettingsGroupSkeleton`, `SettingsRowSkeleton`.
- A feature that does not exist yet is a `SettingsRow` statement, not a disabled control.
- Account and identity come from Clerk (`useUser`, `useClerk`). Never copy Clerk fields into local state. Hand editing to Clerk's profile UI (`ui-clerk-auth`).
- Status in a row is a `SettingsStatus`, the verb is a `SettingsButton`.
- One setting per row. Group by meaning, not by control type.
