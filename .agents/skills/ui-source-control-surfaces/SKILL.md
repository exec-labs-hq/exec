---
name: ui-source-control-surfaces
description: Source control, changes, history, and pull request UI in Exec desktop - 24px IDE density controls, file rows, disclosures, diffs. Use when editing features/workspace/source-control.
---

# Source Control Surfaces

Location: `features/workspace/source-control/components/`.
Shared controls live in `SourceControlControls.tsx`.

| Piece | Source | Notes |
|---|---|---|
| Grouped surface | `cardClass`, `cardHeaderClass` | Same string as `ui-card`. |
| Row list | `RowList` | `divide-rows overflow-hidden rounded-compact-control border border-border bg-background/40`. |
| Buttons | `Action`, `CompactIconAction` | 24px, `rounded-compact-control` (`ui-button`). |
| Inputs | `fieldClass`, `compactInputClass` | Neutral focus (`focus:border-border-strong`), `ui-text-input`. |
| Select | `CompactSelect` | `ui-select`. |
| Disclosure | `PanelDisclosure` | `ui-disclosure`. |
| File row | `ChangedFileRow` | Status letter colored: A or U `text-success`, D or conflict `text-danger`, R or C `text-primary`, else `text-warning`. |
| Confirm | `ConfirmAction`, `ActionConfirmation` | Inline confirm (`ui-confirm-dialog`). |
| Tabs | `SourceControlTabs` | Three equal segments in a quiet `bg-muted/60` track, active segment lifts to `bg-background` with a hairline, count badge on Changes. |
| Patches | `ComparisonPatch`, `PullRequestPatch`, `patch-lines.ts` | `ui-code-block`. |
| Pull request | `PullRequestPane`, `PullRequestMetadata`, `PullRequestDiscussion` | |

## Rules

- This pane is denser than the rest of the app: 24px controls, `text-xs`, `rounded-compact-control`. Do not mix 28px Settings controls into it.
- File names truncate from the start of the directory and keep the base name readable (`splitFilePath`).
- Status needs a letter or word, not only color.
- Destructive row actions (discard) use inline confirm.
- Busy rows disable their actions and keep geometry.
- Pagination and large lists are bounded (`PullRequestPagination`).
- Reading regions (diff headers, section labels) have no hover wash.

## History

- Sections (Commits, Branches, Saved work, Manage, Compare) are independent disclosures: opening one never closes another. Keep the open set as a `Set`, not a single id.
- Commits are edge-to-edge hairline rows: subject plus `HEAD` tag, then author on the left, short hash on hover and date on the right. No graph dots, no connecting line, no avatar circle, no middle-dot separator.
