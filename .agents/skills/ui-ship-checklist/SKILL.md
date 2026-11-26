---
name: ui-ship-checklist
description: Pre-ship checklist and verification steps for any Exec desktop UI change - audits, preview screenshots, a11y pass, tests, file budgets. Use before calling UI work done.
---

# UI Ship Checklist

Run through this for every UI change.

## Design

- [ ] Used an existing shared component or primitive, or extended it. Checked `ui-design-router`.
- [ ] Only tokens: no hex, rgba, arbitrary radius, shadow, or duration.
- [ ] Radius, shadow, type, spacing match the generic skill for each element used.
- [ ] Repeated items are rows in one group, not a card each.
- [ ] Hover only on actionable things (`interactive-surface` or `interactive-card`).
- [ ] Both light and dark checked.
- [ ] Loading, empty, error, and populated states all exist.
- [ ] Long text truncates, narrow widths (`240-280px` side rails/inspectors) do not squeeze `flex-1` text into 1-word vertical columns: stack card/empty-state action buttons in a bottom row beneath the horizontal `[icon + copy]` row, use 2-row layouts when combining text inputs with multiple action buttons, and size 2-line subtitle `PopoverMenu`s at `>= 280px`.
- [ ] Copy follows `ui-copy-voice`: no em dash, no banned jargon.

## Accessibility

- [ ] Keyboard only pass: reach, focus ring, activate, Escape (including portaled popovers/menus while focus remains on the trigger), focus return. Never put `focus-within:ring-*` on multi-control structural `<section>` wrappers or `focus-visible:ring-*` on programmatic `tabIndex={-1}` containers.
- [ ] Names on icon-only controls, roles on custom widgets.
- [ ] Status not conveyed by color alone.

## Structure

- [ ] New files under 300 lines, placed per `desktop-architecture`.
- [ ] Heavy engines lazy loaded, timers and listeners cleaned up (`memory-optimization`).
- [ ] Presentational components import no IPC.

## Audits

```sh
cd apps/desktop/ui
grep -rnE 'rounded-(xs|md|lg|xl|2xl|\[)|shadow-(sm|md|lg|xl|2xl)\b|duration-[0-9]' . --include=*.tsx | grep -v __tests__
grep -rnE '(bg|text|border)-\[#|rgba\(' . --include=*.tsx | grep -v __tests__
grep -rnP '\x{2014}' . --include=*.tsx | grep -v __tests__
```

## Visual QA

Use `workspace-ui-preview` to render the real component with realistic data and screenshot each state: default, empty, loading, error, long text, light, dark.
Look at the capture and fix anything off, including pre-existing issues you notice.

## Tests

Add or update the single test file for what you changed, run only that file while coding (`fast-test-case-verify`).
Run `bash scripts/agents/agent-verify` once before Done.

## Keep skills current

If you added or changed a shared component, token, or pattern, update its `ui-*` skill and the table in `ui-design-router`.
