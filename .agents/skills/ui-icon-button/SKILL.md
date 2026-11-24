---
name: ui-icon-button
description: Icon-only buttons in Exec desktop UI - IconAction, Astryx Button isIconOnly, close and dismiss buttons, tooltips. Use for any square icon control.
---

# Icon Buttons

## Shared component

`apps/desktop/ui/components/IconAction.tsx`

```tsx
<IconAction label="Open in editor" icon={OpenRefGlyph} onClick={open} />
<IconAction label="Close" icon={XGlyph} onClick={close} hasTooltip={false} />
```

- 28px square (`h-7 w-7`), `rounded-sm`, `text-muted-foreground`, hover `text-foreground`, `interactive-surface`.
- `label` is both the `aria-label` and the tooltip.
- Turn the tooltip off only for universally read icons such as close.
- Disabled: `disabled:opacity-50 disabled:cursor-default`.

## Other sizes

| Where | Component |
|---|---|
| Toolbars with Astryx buttons | `Button isIconOnly variant="ghost" size="sm"` |
| Source control rows | `CompactIconAction` in `SourceControlControls.tsx` |
| Notice dismiss | 24px `size-6 rounded-sm` inside `ErrorNotice` |
| Row hover actions | `IconAction` revealed with `group-hover` and `focus-within` |

## Rules

- Always an accessible name.
- Icon is `xsm`, `color="inherit"`.
- Hit target at least 24px.
- Put row-level icon actions at the trailing edge, aligned, `gap-0.5` between them.
- Hidden-until-hover actions must also appear on `focus-within` so keyboard users see them.
- Destructive icon actions use `text-danger` and rely on the danger wash from `interactive-surface`.
