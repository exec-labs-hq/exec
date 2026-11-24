---
name: ui-badge-pill
description: Status pills, count badges, meta chips, and semantic tokens in Exec desktop UI. Use when showing state, a count, or a small read-only fact.
---

# Badges, Pills, Tokens

## Choose

| Need | Component |
|---|---|
| State of a thing (Working, Done, Failed) | `StatePill` over `SemanticToken` |
| Any tone token | `SemanticToken` in `components/SemanticToken.tsx` |
| Project or branch context | `ContextToken` in `components/ContextToken.tsx` |
| Small fact on a row (duration, trigger) | `LoopMetaPill` pattern |
| Read-only state in Settings | `SettingsStatus` |
| List of capabilities in Settings | `SettingsTokenList` |
| Count in a tab or header | count badge (see `ui-tabs`) |

Never import `@astryxdesign/core/Token` or pick palette colors (`cyan`, `orange`, `purple`, `pink`) in feature code.

## SemanticToken tones

| Tone | Astryx color | Use |
|---|---|---|
| `neutral` | gray | Context, counts, Saved, Queued, Idle, Stopped, Ended. |
| `active` | blue | Live work: Working, Waiting, Starting. |
| `success` | green | Done, Reviewed, Succeeded, High confidence. |
| `warning` | yellow | Draft, Modified, needs Review, medium confidence. |
| `danger` | red | Failed, Error, low confidence. |

```tsx
<SemanticToken tone="success" label="Done" />
<StatePill tone={state.tone} label={state.label} title="Finished 2 minutes ago" />
```

`StatePill` (`features/loops/components/LoopSurfaceState.tsx`) wraps a token and adds a tooltip when `title` is given.

## Meta pill

```
inline-flex h-5 shrink-0 items-center gap-1 rounded-compact-control border border-border/60 bg-muted/55 px-1.5
tabular-nums type-hint normal-case tracking-normal text-muted-foreground
```
With an optional leading `xsm` icon.
Pills in a row sit in `flex flex-wrap items-center gap-1.5`.

## SettingsStatus tones

`success`, `attention`, `neutral`, `danger`.
`rounded-sm px-2 py-0.5 type-hint normal-case tracking-normal`, tinted bg and border from the status token.
Read-only. Verbs belong in buttons.

## Rules

- A pill is never clickable. A clickable chip is a button or filter Pill.
- State needs a text label, not only a dot.
- One state pill per row. Put extras in meta pills.
- Pills never wrap their own text, use `shrink-0`.
- Sentence case labels.
