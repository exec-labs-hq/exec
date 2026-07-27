# Exec Desktop Design System

`index.css` is the single source of truth for every Exec-owned desktop visual
value. Exec Console, overlay, toast, and onboarding all import it directly and render
inside the shared value-free `ui/shared/AppTheme.tsx` Astryx adapter.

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
ui/shared/AppTheme.tsx (mode/context/icons only; no visual values)
             |
   Exec Console · Overlay · Toast · Onboarding
```

Astryx remains the component system. Tailwind remains the component-composition
API. They do not own separate Exec palettes: both reference variables declared in
`index.css`.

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

- onboarding illustration/SVG artwork
- syntax and file-type colors
- user/project/sample-data colors
- aura/mask artwork
- browser-only dev toolbar and wallpaper framing

The exception paths are explicit in `scripts/check-design-system.mjs`. New
exceptions need a colocated explanation and review; do not expand the allowlist
just to bypass a failed check.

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
npm --prefix apps/desktop run design:check
npm --prefix apps/desktop run typecheck
npm --prefix apps/desktop run build
```

7. Visually verify Exec Console, overlay, toast, onboarding, focus, and reduced motion
   when changing a shared primitive.

## Enforcement

`npm run design:check` fails when:

- a deleted design source returns;
- a window does not import `index.css` exactly once;
- a legacy token name is used;
- a CSS custom property references itself;
- application chrome introduces a color literal outside `index.css`;
- `AppTheme` stops using the prebuilt theme or gains visual values.
