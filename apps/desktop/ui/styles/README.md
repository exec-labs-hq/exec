# Exec Desktop Design System

`index.css` is the single source of truth for every Exec-owned desktop visual
value. Exec Console, overlay, and sign-in all import it directly and render
inside the shared value-free `ui/components/AppTheme.tsx` Astryx adapter.

## Architecture

```text
ui/styles/index.css
  ├─ canonical dark/light semantic variables
  ├─ Tailwind v4 @theme inline aliases
  ├─ Astryx semantic-variable bridge
  ├─ product typography utilities
  └─ fonts + reduced-motion contract
             |
             v
ui/components/AppTheme.tsx (mode/context/icons only; no visual values)
             |
   Exec Console · Overlay · Toast · Onboarding
```

Astryx remains the component system. Tailwind remains the component-composition
API. They do not own separate Exec palettes: both reference variables declared in
`index.css`.

## Interaction feedback

Use `interactive-surface` for neutral buttons, menu items and actionable rows.
Use `interactive-card` for bordered cards and empty-state surfaces. Its gradient
underlay fades over the existing background without changing layout or elevation.
Keep each control's visible keyboard focus ring and its existing selected state.

Keep reading surfaces quiet: tool-call, Input/Output, Thought, Result and detail
disclosure headers, section labels, and read-only output lines have no hover wash.
Preserve their disclosure controls and visible keyboard focus. Reserve hover
surfaces for actionable buttons, menus and navigation rows, and keep a card's
highlight on its outer surface rather than adding washes to nested content.

Both utilities live in `interaction.css` and use the `--interaction-*` tokens
from `index.css`. They exclude disabled and semantically selected controls, gate
pointer feedback on hover-capable input, and honor reduced motion. Destructive
surface actions retain a danger wash through their `text-danger`,
`text-destructive` or matching hover text classes. Filled primary and destructive
buttons retain Astryx's variant styling; its neutral hover overlay uses the same
brand wash. Avoid adding separate neutral hover background classes alongside
these utilities. Card hosts reserve `::before` for the decorative underlay.

## Token Taxonomy

### Conventional application roles

Use these for ordinary application chrome:

- `background` / `foreground`
- `card` / `card-foreground`
- `popover` / `popover-foreground`
- `primary` / `primary-foreground`
- `secondary` / `secondary-foreground`
- `muted` / `muted-foreground`
- `accent` / `accent-foreground`
- `destructive` / `destructive-foreground`
- `border`, `border-strong`, `input`, `ring`
- `sidebar` and its foreground/accent/border/ring roles

Tailwind examples:

```tsx
<section className="border border-border bg-card text-card-foreground" />
<button className="bg-primary text-primary-foreground focus-visible:ring-ring" />
<p className="text-muted-foreground" />
```

### Exec voice-state roles

These meanings must remain distinct:

- `listen`: the user is being heard
- `agent`: agent voice, thought, or authored output
- `act`: tools and execution
- `success`, `danger`, `warning`: outcome/status semantics

```tsx
<StatusDot className="bg-act" />
<span className="text-listen">Listening</span>
```

Do not substitute `destructive` for `listen`; similar hues do not imply the same
meaning.

### Specialized chrome

A small set of approved surfaces preserve intentional product treatments that
do not fit the general surface ladder, such as the voice control, floating
composer, user message, aura, profile avatar, and overlay neutrals. Prefer the
general roles first; add a specialized role only when the value is reused or
its distinct appearance is intentional and approved.

### Typography

Families and role sizes live in `index.css`. Use Tailwind roles:

- `font-ui`, `font-display`, `font-mono`
- `type-display`, `type-transcript`, `type-caption`, `type-hint`, `type-button`

The `type-*` names are Tailwind `@utility` definitions, not a second stylesheet.

### Motion

Use canonical duration/easing variables:

```tsx
className="transition-colors duration-(--duration-fast) ease-standard"
```

Available product durations include fast, medium, wake, segment, and dock.
`prefers-reduced-motion` zeroes them centrally, so do not hardcode reusable
transition durations in components.

## Dark And Light Modes

Dark is the production default. The shared selector contract is:

```html
<html data-theme="dark">
<html data-theme="light">
```

`@custom-variant dark` follows this attribute. Add mode-dependent values only in
the canonical `:root` or `[data-theme='light']` blocks; do not create a second
page-specific theme.

## Astryx Rules

- Use Astryx components before inventing equivalent controls.
- `AppTheme.tsx` must stay value-free and import the prebuilt neutral theme.
- Exec values override Astryx semantic variables under
  `[data-astryx-theme='neutral']` in `index.css`.
- React icon registration is runtime plumbing and may remain TypeScript.
- Never add `defineTheme()` with colors, typography, radii, shadows, or motion in
  application source.

## Residual CSS Rules

Window CSS files are allowed for:

- Tauri/static `html`, `body`, and root geometry
- keyframes and replayable animation hooks
- masks, pseudo-elements, and complex selectors
- native-window transparency behavior

They must consume variables from `index.css` and must not declare reusable
visual literals.

## Intentional Literal Exceptions

Some colors are content, not application chrome:

- product illustration/SVG artwork
- syntax and file-type colors
- user/project/sample-data colors
- aura/mask artwork
- browser-only dev toolbar and wallpaper framing

## Making A Design Change

1. Edit the canonical value in `ui/styles/index.css`.
2. If a new role is required, declare it once in the canonical dark block and
   add a light override only when needed.
3. Add a Tailwind alias under `@theme inline` using `var(...)`; never repeat the
   literal.
4. Add an Astryx alias only if an Astryx component consumes that semantic role.
5. Use the resulting utility or variable in components.
6. Run:

```bash
npm --prefix apps/desktop run typecheck
npm --prefix apps/desktop run build
```

7. Visually verify Exec Console, overlay, sign-in, focus, and reduced motion
   when changing a shared primitive.
