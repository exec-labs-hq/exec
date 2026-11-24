---
name: ui-avatar
description: Avatars and identity marks in Exec desktop UI - BotAvatar, ProfileAvatar, ModelMakerIcon, logo. Use when showing a person, bot, model maker, or brand.
---

# Avatars and Identity

| Need | Component | Notes |
|---|---|---|
| A bot or assistant | `components/BotAvatar.tsx` | `size` is `xs` 20, `sm` 24, `md` 28, `lg` 40. `preset` picks look. `animated` only for active Voice surfaces. `label` makes it an `img`, otherwise `aria-hidden`. |
| A person's account | `components/ProfileAvatar.tsx` | `size` `sm` (`size-4`, toolbar) or `md` (`size-7`, settings). Falls back to `ProfileGlyph` in `bg-muted rounded-pill`. Image is `rounded-pill border border-border object-cover`. |
| A model maker mark | `components/brand/ModelMakerIcon.tsx` | Assets in `brand/maker-assets`. |
| Exec logo, wordmark | `ExecLogo`, `ExecWordmark` | Do not recolor. |
| Site favicon | `SiteIcon` | |
| Loading mascot | `PillLoader` | `ui-loading`. |

## Rules

- Decorative when a name is shown beside it: no `alt`, `aria-hidden`.
- Informative alone: give `label` or `title`.
- Never stretch or crop the bot shape. Only the provided sizes.
- Never animate avatars outside active voice states (hidden animation loops are forbidden).
- Avatar plus name rows: `flex items-center gap-2`, name `type-caption font-medium`.
