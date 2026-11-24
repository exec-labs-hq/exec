---
name: ui-loops-surfaces
description: Loops feature UI in Exec desktop - index, templates, configuration drawer, run page, history rows, stepper, tabs, result. Use when editing anything under features/loops.
---

# Loops Surfaces

Built from the generic skills. This file lists how Loops composes them.

| Surface | Files | Built from |
|---|---|---|
| Screen and header | `LoopSurfaceLayout.tsx` | `ui-page-layout`, `ui-page-header` |
| Grouped runs and facts | `LoopCardGroup.tsx` | `ui-card`, `ui-list-row` |
| Run history row | `LoopRunHistoryRow.tsx` | `ui-list-row` (whole row opens, chevron nudge) |
| State and meta pills | `LoopSurfaceState.tsx`, `LoopCardGroup.tsx` | `ui-badge-pill` |
| Start and template cards | `LoopSurfaceCards.tsx`, `LoopStartCards.tsx`, `LoopTemplateCards.tsx` | `ui-card` tile |
| Index table and toolbar | `LoopsIndexTable.tsx`, `LoopsIndexToolbar.tsx`, `LoopSurfaceControls.tsx` | `ui-list-row`, `ui-segmented-control` (Pill) |
| Run tabs | `LoopRunTabs.tsx` | `ui-tabs` |
| Run stepper | `LoopRunStepper.tsx` | `ui-icon-button` (ghost icon Buttons in a `nav`) |
| Configuration | `LoopConfigurationDrawer.tsx` | `ui-drawer` |
| Delete and stop | `LoopActionConfirmations.tsx` | `ui-confirm-dialog` |
| Overflow menus | `LoopOverflowMenu.tsx`, `LoopDetailOverflowMenu.tsx` | `ui-menu` |
| Schedule picker | `LoopSchedulePicker.tsx`, `LoopAnchoredPopover.tsx` | `ui-popover` |
| Notices | `LoopsNotice.tsx`, `LoopDetailPage.tsx` | `ui-banner`, `ui-error-notice` |
| Loading | `LoopsGridSkeleton` | `ui-loading` |

## Run page

- Header with back link, title, state pill, and the Run stepper (hidden when there are no neighbours).
- Underlined tabs switch views (Result, Conversation, Timeline, details). Count badge `urgent` for work waiting on the person.
- Result and Conversation reuse the transcript primitives (`ui-transcript-thread`).
- Run history opens a Run on click. It does not expand inline.

## Rules

- State tones come from `loopRunState` and `loopState` in `model/`, mapped to `SemanticTokenTone`. Do not pick colors in components.
- Times from `model/run-history.ts` (`formatClock`, `formatElapsed`, `runMoment`) and `loop-time-formatters.ts`.
- Page column 920px (`COLUMN`) or 880px (`NARROW_COLUMN`).
- Domain copy: Loop and Run are capitalized product nouns.
- Keep new components under 300 lines and pure presentational. Data lives in `runtime/` hooks and `model/`.
