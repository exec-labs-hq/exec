---
name: ui-icons
description: How to use icons in Exec desktop UI - the Glyph catalog, Astryx Icon sizes, and adding a new glyph. Use whenever a component needs an icon.
---

# Icons

## Rule

Import a named glyph from the catalog and render it with Astryx `Icon`.

```tsx
import { Icon } from '@astryxdesign/core/Icon';
import { ChevronRightGlyph } from '../../../components/icons/index.js';

<Icon icon={ChevronRightGlyph} size="xsm" color="inherit" />
```

- Catalog: `apps/desktop/ui/components/icons/catalog/` (`navigation.ts`, `workspace.ts`, `documents.ts`, barrel `public.ts`, re-exported by `components/icons/index.ts`).
- Glyphs wrap lucide icons in a shared stroke style, so every icon looks the same weight.
- Names end in `Glyph` and describe the concept, not the lucide name (`LoopGlyph`, `ForgetGlyph`, `TakeOverGlyph`).

## Sizes

| `size` | Use |
|---|---|
| `xsm` | Default everywhere: rows, buttons, menus, tabs, pills. |
| `sm` | Slightly larger standalone icons. |
| `md` | Hero empty-state badge only. |

Always `color="inherit"`.
The parent sets color with `text-muted-foreground`, `text-foreground`, `text-success`, and so on.

## Icon tile

A leading icon in a row sits in a quiet tile:
`flex size-8 shrink-0 items-center justify-center rounded-sm border border-border/60 bg-muted/50 text-muted-foreground`.
Smaller tiles use `size-7` with `rounded-compact-control bg-muted`.

## Icon-only controls

Must have an accessible name.
Use `IconAction` (`ui-icon-button`) or Astryx `Button isIconOnly`.
Decorative icons next to text need no label.
A decorative wrapper gets `aria-hidden="true"`.

## Adding a glyph

1. Add the lucide import and export in the matching catalog file.
2. Re-export from `catalog/public.ts`.
3. Use the glyph. Do not import `lucide-react` in a feature component for a new icon.

Existing direct `lucide-react` imports are legacy.
When touching such a file, migrate the icon to a glyph if it is cheap.

## Brand and avatars

Model maker marks: `components/brand/ModelMakerIcon.tsx`.
Logo: `ExecLogo`, `ExecWordmark`.
See `ui-avatar`.

## Forbidden

- Emoji as icons.
- Inline `<svg>` for common concepts that a glyph covers.
- Icon size set with `w-4 h-4` on `Icon`. Use the `size` prop.
