---
name: ui-tokens-color
description: Color and surface tokens for Exec desktop UI, light and dark. Use when choosing any background, text, border, status, or accent color, or when you are tempted to write a hex, rgba, or Tailwind palette color.
---

# Color Tokens

Source of truth: `apps/desktop/ui/styles/index.css`.
Components never restate a color.
Light and dark are handled by the tokens, so one class works in both themes.

## Surfaces

| Class | Use |
|---|---|
| `bg-background` | Window and page background. |
| `bg-card` / `bg-card/60` | Card and group surface. Groups use `bg-card/60`. |
| `bg-floating-panel` | Menus and floating panels. |
| `bg-popover` | Popover surfaces. |
| `bg-muted` / `bg-muted/50` | Subtle fill, icon tiles, pills, hover. |
| `bg-accent` | Selected or stronger hover. |
| `bg-sidebar` | Left rail. |
| `bg-home-card`, `bg-home-card-hover` | Home project cards only. |
| `bg-user-message` | User message bubble. |

## Text

| Class | Use |
|---|---|
| `text-foreground` | Primary text. |
| `text-muted-foreground` | Secondary text, labels, icons at rest. |
| `text-primary` | Accent text and active indicators. |
| `text-success`, `text-warning`, `text-danger` / `text-destructive` | Status text. |
| `text-agent`, `text-listen`, `text-act` | Voice and agent state. |

## Borders

- `border-border` is the standard hairline.
- `border-border-strong` is emphasis, open menus, focus.
- `border-border/60` is for chips and tiles inside a card.
- Status borders are `border-destructive/20`, `border-warning/25`, `border-success/20`.

## Accent

- `bg-primary` (periwinkle) is the interactive indicator: primary button, progress fill, active tab underline, focus ring (`ring-ring`).
- Primary button text is `text-primary-foreground`.
- Hover wash is `--interaction-wash`, applied only through `interactive-surface`.

## Status color mapping

Use `SemanticToken` for tone pills, never raw palette names.
See `ui-badge-pill` for the five tones.

## Opacity

Prefer token plus opacity (`bg-muted/50`, `border-border/60`) over a new color.
Resolved or disabled rows mute text only, never fade the whole control.

## Forbidden

- `#hex`, `rgb()`, `rgba()`, `bg-[#...]`, `text-[#...]`, `border-[#...]`.
- Tailwind palette colors (`bg-zinc-900`, `text-gray-500`, `text-cyan-400`).
- Duplicating a theme with `dark:` pairs when a token already switches.

## Accepted exceptions

- `AuthHero.tsx` light card on dark.
- File-type brand colors in `features/workspace/files/components/WorkspaceFileBadge.tsx`.

Any new exception needs a code comment saying why no token fits.

## Adding a token

1. Add the dark and light value in `index.css`.
2. Bridge it in the Tailwind `@theme inline` block.
3. Use the utility.
4. Update this skill and `docs/architecture/design-system.md`.

## Audit

```sh
grep -rnE '(bg|text|border)-\[#|rgba\(' apps/desktop/ui --include=*.tsx | grep -v __tests__
```
