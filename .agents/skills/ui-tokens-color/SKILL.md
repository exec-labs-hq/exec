---
name: ui-tokens-color
description: Color and surface tokens for Exec desktop UI, light and dark. Use when choosing any background, text, border, status, or accent color, or when you are tempted to write a hex, rgba, or Tailwind palette color.
---

# Color Tokens

Source of truth: `apps/desktop/ui/styles/index.css`.
Components never restate a color.
Light and dark are handled by the tokens, so one class works in both themes.

## Surfaces

| Class / Token | Dark (`:root`) | Light (`[data-theme='light']`) | Use |
|---|---|---|---|
| `bg-background` | `#1b1b1c` | `#faf8f4` | Window and page background. Dark is charcoal, never near-black. |
| `bg-sidebar` | `#212122` | `#e8e5de` | Title bar and left/right rails, one step lighter than the page. |
| `bg-card` / `bg-card/60` | `#242425` | `#ffffff` | Card and modal surface. Grouped bands use `bg-card/60`. |
| `bg-floating-panel` | `#272728` | `#ffffff` | Menus, toasts, and floating panels. |
| `bg-control` | `#2a2a2b` | `#ffffff` | Elevated interactive controls. |
| `bg-popover` | `var(--card)` | `#ffffff` | Popover surfaces. |
| `bg-muted` / `bg-muted/50` | `rgb(255 255 255 / 5%)` | `rgb(0 0 0 / 5%)` | Subtle fill, icon tiles, pills, hover. |
| `bg-accent` | `rgb(255 255 255 / 9%)` | `rgb(0 0 0 / 8%)` | Selected or stronger hover. |
| `bg-home-card`, `bg-home-card-hover` | `#232324`, `#29292a` | `#ffffff`, `#f4f2ec` | Home project cards only. |
| `bg-user-message` | `#2c2526` | `#eee8e6` | User message bubble. |
| `--terminal-ansi-black` | `#3a3a3d` | terminal light palette | Readable ANSI black on charcoal dark terminal surfaces. |

### Entry backgrounds

Pair `surface-stage` with `bg-background` on Home and empty workspace or chat entry screens. It adds a diagonal wash using `--primary`, then fades into the page fill. True Black and forced-colors mode use the solid fill alone.

The onboarding preview panel uses a brushed, primary-tinted background over its `bg-sidebar` fill. True Black and forced-colors mode use the solid panel fill.

## Text and Semantic State

| Class / Token | Dark (`:root`) | Light (`[data-theme='light']`) | Use |
|---|---|---|---|
| `text-foreground` | `#ededed` | `#1b1917` | Primary text. |
| `text-muted-foreground` | `rgb(237 237 237 / 68%)` | `rgb(27 25 23 / 68%)` | Secondary text, labels, icons at rest. |
| `text-primary` / `bg-primary` | `#939df8` (fg `#0a0a0b`) | `#404bc4` (fg `#ffffff`) | Accent text, primary button, progress fill, active tab underline, focus ring (`ring-ring`). |
| `text-destructive` / `text-danger` / `bg-destructive` | `#ff7a7f` (fg `#0a0a0b`) | `#b0191f` (fg `#ffffff`) | Error and destructive status. |
| `text-listen` | `#ff806b` | `#a82d16` | Listening voice state. |
| `text-success` / `bg-success` | `#57c48b` (fg `#0a0a0b`) | `#136639` (fg `#ffffff`) | Verified completion and success state. |
| `text-act` / `text-warning` | `#e3a63c` | `#7c4f00` | Acting voice state and warning status. |
| `text-agent` | `var(--primary)` | `var(--primary)` | Agent voice state. |

## Borders

- `border-border` (`rgb(255 255 255 / 7%)` dark, `rgb(0 0 0 / 8%)` light) is the standard hairline and resting prompt composer border.
- `border-border-strong` (`rgb(255 255 255 / 12%)` dark, `rgb(0 0 0 / 14%)` light) is emphasis, open menus, and compact input focus (`focus:border-border-strong`).
- `--composer-focus-border` (`rgb(255 255 255 / 22%)` dark, `rgb(27 25 23 / 30%)` light) is the neutral focus border on Home, Docked, and compact prompt composers (`focus-within:border-(--composer-focus-border)`).
- `border-border/60` is for chips and tiles inside a card.
- Status borders are `border-destructive/20`, `border-warning/25`, `border-success/20`.

## Accent and Interaction

- `bg-primary` is the interactive indicator: primary button, progress fill, active tab underline, focus ring (`ring-ring`), and `dragOver` file drop ring on composers (never input focus).
- Primary button text is `text-primary-foreground` (`#0a0a0b` dark, `#ffffff` light).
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
2. Map it in the Tailwind `@theme inline` block.
3. Use the utility.
4. Update this skill and `docs/architecture/design-system.md`.

## Audit

```sh
npm --prefix apps/desktop exec vitest -- run \
  ui/__tests__/design-system-guard.test.ts \
  ui/styles/__tests__/theme-contrast.test.ts

grep -rnE '(bg|text|border)-\[#|rgba\(' apps/desktop/ui --include='*.tsx' | grep -v __tests__
```
