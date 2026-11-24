---
name: ui-banner
description: Inline status banners in Exec desktop UI using Astryx Banner for persistent section or page messages. Use for stale data, paused work, truncated lists, or warnings above content.
---

# Banners

Astryx `Banner`.

```tsx
<Banner status="error" title="Couldn't refresh plans." description="Showing the last known plans."
  container="section" endContent={retry} />
<Banner status="warning" title="Showing the newest plans."
  description="This project has more plans than the board can list." container="section" />
<Banner status="error" container="card" title="..." className="w-full max-w-[320px]" endContent={retry} />
```

- `status`: `error`, `warning` (and info).
- `container="card"` for a standalone centered message, `container="section"` for a strip above page content.
- Retry control goes in `endContent`.
- Title is a full sentence ending in a period. Description is optional and gives the safe state.

## Banner vs ErrorNotice

| | Banner | ErrorNotice |
|---|---|---|
| Lifetime | Tied to state, disappears when resolved | Event, dismissable |
| Position | In the layout flow | In flow or floating stack |
| Actions | `endContent` | `action`, `secondaryAction`, retry wiring built in |

Use Banner when the condition is a property of what is on screen.
Use `ErrorNotice` when an action failed.

## Rules

- At most one banner per region.
- Keep stale content visible under the banner.
- No custom colors. Status drives color.
