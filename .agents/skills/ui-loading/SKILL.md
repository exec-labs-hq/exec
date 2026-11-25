---
name: ui-loading
description: Loading, skeleton, spinner, progress, and lazy-surface rules for Exec desktop UI. Use whenever something is waiting for data or a chunk.
---

# Loading

## Choose

| Situation | Use |
|---|---|
| Content layout known (list, grid, settings) | Skeleton from `components/skeletons/primitives` |
| Small inline or button wait | `LoadingIndicator` |
| Long operation with phases | `ProgressModal` (`ui-modal`) |
| Chat has accepted work, no event yet | `ThreadLoadingIndicator` |
| Branded wait (startup, voice) | `PillLoader` |
| Lazy chunk | `LazySurface`, `lazyWithRetry` |

## Skeletons

```tsx
import { SkeletonLine, SkeletonCircle, LoopsGridSkeleton, SettingsGroupSkeleton } from '../../components/skeletons';
```

- Atoms: `SkeletonLine` (`width`, `height`, `radius`, `index`), `SkeletonCircle`, `SkeletonParagraph`.
- Composed: `LoopsGridSkeleton`, `AgentSessionsSkeleton`, `ThreadTranscriptSkeleton`, `PickerMenuSkeleton`, `SettingsGroupSkeleton`, `SettingsRowSkeleton`, `NotificationListSkeleton`.
- Match the real layout so nothing shifts when data arrives: same card frame (`rounded-card border border-border bg-card/60 shadow-inset-hairline`), same padding.
- Pass an increasing `index` so the shimmer staggers.
- Accessibility: wrapper `role="status"` with `<p className="sr-only">Loading Loops</p>`, visual blocks `aria-hidden="true"`.
- Add a new composed skeleton to the matching file in `skeletons/primitives/` and export from `public.ts`.
- Radius on bars is the Astryx scale or `rounded-compact-control`. Never `rounded-xs`.

## LoadingIndicator

`components/LoadingIndicator.tsx`: Astryx `Spinner` plus label.
`label` names the resource ("Loading plans"), `visuallyHidden` when the control already says it, `shade="inherit"` inside buttons.
It owns presentation only. The caller owns timeouts, retries, and state.

## Progress bar tokens

Shared primitive: `apps/desktop/ui/components/ProgressBar.tsx` (`label`, `value`, `indeterminate`).
Fill `bg-primary`, track `bg-muted`, height `h-[3px]`, transition `duration-(--duration-medium)`, indeterminate `w-1/3 animate-pulse`.
## Lazy surfaces

Heavy UI (Monaco, xterm, pdf, canvas, mermaid, katex) loads through `lazyWithRetry` inside a `LazySurfaceBoundary`.
Never import those eagerly into cold-boot entrypoints.
Failure shows a recovery card with a retry button (`RecoveryGlyph`).

## Rules

- Show a skeleton only after about 150ms for fast calls if flashing is a risk. Never block interactive chrome.
- No spinners as page content when layout is known.
- No indeterminate animation running while hidden.
- Pending buttons keep their width and show a spinner.
