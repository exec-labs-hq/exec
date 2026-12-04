# Design System Contract

> Agents: the component-by-component rules live in `.agents/skills/ui-*`. Start at `.agents/skills/ui-design-router/SKILL.md`.
> This file stays the token and contract reference.

Rules derived from the Exec desktop design system audit.
The single source of truth is `apps/desktop/ui/styles/index.css`.
Every visual decision must trace to a token defined there.

## The Token Contract

**One source of truth.**
`apps/desktop/ui/styles/index.css` defines all design values once as CSS custom properties.
These are mapped into Tailwind utilities and Astryx variables in the same file.
No component, utility, or CSS file may redefine these values.

**Use tokens, not literals.**
If a token exists for a value, use it.
If no token exists, add one to `index.css` before using the value in a component.
Never hardcode a raw color, shadow, or border-radius that has a token equivalent.

## Radius Tokens

Four semantic radius tokens. Use only these - never geometric Tailwind aliases.

| Token | Value | Use |
|---|---|---|
| `rounded-card` | 8px (`--radius`) | Surface containers: modals, cards, dropdowns, popovers, bordered section panels |
| `rounded-sm` | 4px (`--radius-small`) | Element controls: buttons, rows, pills, inputs, icon buttons, alerts |
| `rounded-compact-control` | 3px (`--radius-compact-control-base`) | Dense micro controls and status labels where the standard element radius reads too soft |
| `rounded-pill` | 28px (`--radius-pill-base`) | Pill-shaped elements |

**Forbidden aliases** (break the single-token contract - changing `--radius` won't cascade):
- `rounded-xl` - 12px, bypasses `rounded-card` (`8px`)
- `rounded-lg` - 8px, same computed value as `rounded-card` (`--radius`) but not token-linked
- `rounded-md` - 6px, used for controls but not aligned to `--radius-small` (`4px`)
- `rounded-2xl` - 16px, only acceptable as an intentional design exception with a comment

## Shadow Tokens

| Token | Use |
|---|---|
| `shadow-floating` | Overlays, menus, progress modals, floating cards - `--floating-shadow` |
| `shadow-panel` | Secondary surfaces, sticky bars, caption tooltips - `--panel-shadow` |
| `shadow-inset-hairline` | Inset top highlight on interactive surfaces - `--inset-hairline-shadow` |
| `shadow-control` | Controls with elevation - `--control-shadow` |

**Forbidden aliases:**
- `shadow-xl` - use `shadow-floating` for overlays, `shadow-panel` for surfaces
- `shadow-2xl` - use `shadow-floating`
- `shadow-lg` - use `shadow-panel`
- Raw `shadow-[...]` with `rgba()` values - only acceptable for unique design effects with no token equivalent

## Color Tokens

Always use Tailwind tokens that resolve through `@theme inline` in `index.css`.
Never use raw hex values or `rgba()` for values that have token equivalents.

**Core surface and semantic tokens:**

| Token | Dark value (`:root`) | Light value (`[data-theme='light']`) | Use |
|---|---|---|---|
| `bg-background` | `#1b1b1c` | `#faf8f4` | Window and page background (charcoal dark ladder) |
| `bg-sidebar` | `#212122` | `#e8e5de` | Title bar and left/right rails, one step lighter than page |
| `bg-card` | `#242425` | `#ffffff` | Card and modal surfaces (`bg-card/60` for grouped bands) |
| `bg-floating-panel` | `#272728` | `#ffffff` | Menus, toasts, and floating panels |
| `bg-control` | `#2a2a2b` | `#ffffff` | Elevated interactive controls |
| `bg-muted` | `rgb(255 255 255 / 5%)` | `rgb(0 0 0 / 5%)` | Subtle surface, hover state |
| `bg-accent` | `rgb(255 255 255 / 9%)` | `rgb(0 0 0 / 8%)` | Selected state, stronger hover |
| `text-foreground` | `#ededed` | `#1b1917` | Primary text |
| `text-muted-foreground` | `rgb(237 237 237 / 68%)` | `rgb(27 25 23 / 68%)` | Secondary text, labels |
| `border-border` | `rgb(255 255 255 / 7%)` | `rgb(0 0 0 / 8%)` | Standard hairline border, resting composer |
| `border-border-strong` | `rgb(255 255 255 / 12%)` | `rgb(0 0 0 / 14%)` | Emphasized border, open menus, compact input focus |
| `--composer-focus-border` | `rgb(255 255 255 / 22%)` | `rgb(27 25 23 / 30%)` | Neutral focus border on Home, Docked, and compact composers |
| `bg-primary` / `text-primary` | `#939df8` (fg `#0a0a0b`) | `#404bc4` (fg `#ffffff`) | Accent, interactive indicator |
| `text-destructive` / `bg-destructive` | `#ff7a7f` (fg `#0a0a0b`) | `#b0191f` (fg `#ffffff`) | Error and destructive actions |
| `text-listen` | `#ff806b` | `#a82d16` | Listening voice state |
| `text-act` / `text-warning` | `#e3a63c` | `#7c4f00` | Acting and warning state |
| `text-success` / `bg-success` | `#57c48b` (fg `#0a0a0b`) | `#136639` (fg `#ffffff`) | Success state |
| `bg-user-message` | `#2c2526` | `#eee8e6` | User message bubble |

**Specialized tokens:**

| Token | Use |
|---|---|
| `bg-home-card`, `bg-home-card-hover` | Homepage project cards (`#232324` / `#29292a` dark, `#ffffff` / `#f4f2ec` light) |
| `text-agent` | Agent and voice state (`var(--primary)`) |
| `--terminal-ansi-black` | Readable dark-mode ANSI black (`#3a3a3d`) against charcoal terminal surfaces |

**Forbidden:** Raw hex colors like `#0a0a0a`, `#71717a`, `#18181b`. Use the semantic token.

**Entry backgrounds.** Use `surface-stage` with `bg-background` on Home and empty workspace or chat entry screens. A static diagonal wash brings in `--primary` near the entry controls and fades into the page fill. True Black and forced-colors mode use the solid fill alone.

**Acceptable exceptions** (surface-specific palettes):
- `AuthHero.tsx` uses `#0a0a0a` and `#fff` intentionally for its light-card-on-dark surface. This is a deliberate design choice for the auth branding surface.

## Typography Tokens

| Utility | Use |
|---|---|
| `type-display` | Display headings, 22px display face |
| `type-transcript` | Monospace transcript content, 14px |
| `type-caption` | Body labels, 14px |
| `type-hint` | Uppercase fine print, 11.5px |
| `type-button` | Button labels, 13px medium |

For sizes not covered by a utility, use the explicit pixel value that matches the token: `text-[11.5px]` for hint, `text-[12.5px]` for caption, `text-[10px]` for micro.

**Never write `text-[var(--type-hint-size)]`.**
Tailwind resolves a bare `var()` after `text-` as a *color*, so that class emits `color: var(--type-hint-size)` and no font size at all.
The text stays at the inherited 16px and the colour silently becomes invalid.
The named utilities (`text-hint`, `text-caption`) do resolve correctly, but `check-design-system.mjs` currently reads `text-<name>` as a colour utility and flags them, so the pixel literal is the supported form until that guard learns the typography scale.

## Duration Tokens

| Token | Value | Use |
|---|---|---|
| `duration-(--duration-fast)` | 120ms | Hover states, icon button transitions |
| `duration-(--duration-medium)` | 180ms | Surface transitions, progress bars |
| `duration-(--duration-wake)` | 220ms | Panel animations |
| `duration-(--duration-segment)` | 260ms | Segment/mode switches |
| `duration-(--duration-dock)` | 320ms | Dock/undock animations |

**Forbidden:** Raw `duration-150`, `duration-200`, `duration-300`. Use the named tokens so `prefers-reduced-motion` zeroes them automatically through the `index.css` contract.

## Progress Bars

**Fill color:** `bg-primary` (periwinkle `#939df8` dark / `#404bc4` light).
Not `bg-foreground/55` or `bg-foreground/50`. The accent color is the canonical interactive indicator.

**Track color:** `bg-muted`.

**Indeterminate animation:** `w-1/3 animate-pulse` (or `w-2/5`).

**Transition duration:** `duration-(--duration-medium)` (180ms). Not raw `duration-300`.

**Height:** 3px (`h-[3px]`) for compact progress bars in modals.

## Thread Transcript Primitives

The center thread panel uses the reusable components in `apps/desktop/ui/features/conversations/transcript/components/`.
These primitives are the visual contract for structured coding-harness events.

| Component | Use | Constraint |
|---|---|---|
| `ThreadLoadingIndicator` | Accepted work with no useful event yet. | The pixel grid is decorative, while the label and elapsed time are readable text. |
| `ThreadActivityTrace` | Tool progress, task state, and other visible harness activity. | Keep it as a compact inline trace, not a card per row. |
| `ThreadAssistantMessage` | Visible assistant output. | Never use it for hidden reasoning, private deliberation, or internal prompts. |
| `ThreadApprovalRequest` | A focused native decision. | Use only supplied actions and explicit user submission. |
| `ThreadCodeArtifact` | Bounded generated or referenced code. | Use monospace text, a copy action, and a scrollable code body. |

All thread primitives must use the existing semantic color, radius, shadow, typography, and duration tokens.
They must not define a local palette or duplicate light and dark theme rules.
Future harness adapters map structured visible events to these components, but the components do not import adapter, IPC, process, or vendor SDK code.
## Settings Primitives

Every settings section is composed from `apps/desktop/ui/features/settings/primitives/`.
Do not hand-roll a settings header, row, field, button, status pill, or empty state.

| Component | Use |
|---|---|
| `SettingsHeader` | Section identity: icon tile or `leading` badge, title, one-line description, optional actions. |
| `SettingsGroup` | A labelled band of rows. It draws the top hairline, so children only draw their own bottom hairline. |
| `SettingsRow` | Label plus optional sentence on the left, control right-aligned, inline editor as `children`. |
| `SettingsField` | Stacked label and full-width input, for values too long to sit beside a label. |
| `SettingsButton` | 28px action. Variants: `secondary`, `primary`, `quiet`, `danger`. |
| `SettingsInput` | 28px text control. `mono` for paths, commands, and keys. |
| `SettingsSegmented` | Two or three mutually exclusive choices, as a radiogroup. |
| `SettingsStatus` | Read-only state pill: `success`, `attention`, `neutral`, `danger`. Never a verb. |
| `SettingsTabs` | Underlined peer-view tabs within a multi-view Settings section. |
| `SettingsEmpty` / `SettingsError` / `SettingsTokenList` | Empty band, announced failure, and read-only fact chips. |

Rules:
- The primitives are presentational. They must not import IPC, routing, or domain models, so a restyle cannot change behavior.
- Settings renders via `SettingsOverlay.tsx` as `absolute inset-0 z-[70] bg-background` scoped inside `<main>`, clearing the `h-9` top chrome row while leaving the workspace mounted underneath.
- Section navigation lives in the main sidebar via `SidebarSettingsBody` and `SettingsNavigation` (with `Back to app` as the first row, `RailButton` + `Tooltip` when collapsed, and shared `#sidebar-voice-dock` and `Account` footer). Sections render inside a centered `mx-auto w-full max-w-[880px] px-8 pb-10` column (`data-settings-fill` opts out to full-bleed width and height for table views like Archive).
- Row descriptions cap at `max-w-[560px]` so a settings sentence never runs the full column width.
- Account and identity in General read from Clerk through `useUser` and `useClerk`. Never copy Clerk fields into local state, and hand editing back to Clerk's own profile UI.
- A feature that does not exist yet gets a `SettingsRow` statement, never a disabled control.

## Clerk Account Surfaces

Clerk renders the account UI. Style it only through `execClerkAppearance()` in `apps/desktop/ui/platform/clerk/clerk-appearance.ts`.

- Pass `execClerkAppearance()` to every `openUserProfile` call. An unstyled call opens Clerk's default palette inside Exec.
- Set documented `variables` only. Never set `appearance.elements`: those descriptors are shared between components, so an override written for one surface silently restyles another. That is what made the account modal render cramped and undersized.
- Colours resolve from `index.css` custom properties at open time, so a theme switch is reflected and no design value is restated in TypeScript.
- Exec owns the trigger. The sidebar account row is a normal rail row, not Clerk's `UserButton`.

## Astryx Component System

Astryx owns: Button, Dialog, Layout, LayoutContent, LayoutFooter, DialogHeader, TextInput, VStack, HStack, Badge, Icon, Banner, Markdown, Selector, Spinner, StatusDot, Token.

**Before using a component:**
```sh
npx astryx component <Name> --cwd apps/desktop
```

**Component props first.**
Always try to use the component's own props before reaching for Tailwind utilities.

**Astryx + custom surfaces:**
When wrapping Astryx `Dialog` in a custom shell, apply the `.exec-modal` class.
This triggers the height-fix rules in `apps/desktop/ui/styles/console.css` that prevent the Astryx Layout from inflating to `max-height`.

```tsx
<Dialog className="exec-modal" ...>
```

### Semantic Tokens (`SemanticToken`)

Never import `@astryxdesign/core/Token` directly in feature code or pick arbitrary palette colors (`cyan`, `orange`, `purple`, `pink`).
Always use `<SemanticToken>` from `apps/desktop/ui/components/SemanticToken.tsx`, which maps 5 universal semantic intents to Astryx token colors:

| Tone (`SemanticTokenTone`) | Astryx Color | Use Case |
|---|---|---|
| `neutral` | `gray` | Context (project/branch), counts, resting `Saved` state, and `Queued` / `Idle` / `Stopped` / `Ended`. |
| `active` | `blue` | Live in-flight work (`Working`, `Waiting`, `Starting`). |
| `success` | `green` | Verified completion or high-confidence signal (`Done`, `Reviewed`, `Succeeded`, `High`). |
| `warning` | `yellow` | Uncommitted work (`Draft`, `Modified`), needs human review (`Review`), or medium confidence. |
| `danger` | `red` | Terminal error or failed run (`Failed`, `Error`, `Low` confidence warning). |

## Modal Patterns

**Form modals:** Use the `Modal` component from `apps/desktop/ui/components/Modal.tsx`.
It wraps Astryx `Dialog + Layout + DialogHeader` and applies the `.exec-modal` height fix.

**Loading/progress state:** Never show the full form Modal during an active operation.
Use `ProgressModal` from `apps/desktop/ui/features/projects/components/ProgressModal.tsx` instead.
The ProgressModal bypasses the Astryx Layout chain entirely so its height is governed only by its content.

**Why separate components:**
The Astryx `Dialog → Layout → LayoutContent` chain has internal flex/height rules that inflate to `max-height` when content is short. The CSS workaround in `.exec-modal` works for the form case but fails under the loading state because the Dialog still contains the full header + footer chrome. A compact, self-contained `ProgressModal` avoids this entirely.

## Design Audit Verification

Automated design-system and WCAG contrast guards run in Vitest:

```sh
npm --prefix apps/desktop exec vitest -- run \
  ui/__tests__/design-system-guard.test.ts \
  ui/styles/__tests__/theme-contrast.test.ts
```

Quick ad-hoc grep spot-checks:

```sh
# Find radius token violations
grep -rn 'rounded-xl\|rounded-lg\|rounded-md\|rounded-2xl' apps/desktop/ui/ --include='*.tsx' | grep -v node_modules | grep -v 'AuthHero\|intentional'

# Find shadow violations
grep -rn 'shadow-xl\|shadow-2xl' apps/desktop/ui/ --include='*.tsx' | grep -v node_modules

# Find raw color violations
grep -rn 'bg-\[#\|text-\[#\|border-\[#' apps/desktop/ui/ --include='*.tsx' | grep -v node_modules | grep -v 'AuthHero'

# Find raw rgba violations
grep -rn 'rgba(' apps/desktop/ui/ --include='*.tsx' | grep -v node_modules

# Find raw duration violations
grep -rn 'duration-[0-9]' apps/desktop/ui/ --include='*.tsx' | grep -v node_modules
```
