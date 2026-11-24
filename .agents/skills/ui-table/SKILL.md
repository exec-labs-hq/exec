---
name: ui-table
description: Data tables in Exec desktop UI using Astryx Table in compact density, versus hairline row lists. Use for column data with selection or many attributes.
---

# Tables

## Decide

| Data | Use |
|---|---|
| A few facts per item, one primary line | `ui-list-row` |
| Many comparable columns, selection, bulk action | Astryx `Table` |
| Static short header plus rows | list rows with a header row |

## Astryx Table

Reference: `features/settings/archive/ArchiveTable.tsx`.

```tsx
<Table<ArchiveRow>
  aria-label="Archived items"
  data={data}
  columns={columns}
  idKey="key"
  plugins={{ selection }}
  density="compact"
/>
```

- Always `density="compact"` and an `aria-label`.
- Wrap in a `fieldset` with an `sr-only` `legend` when selection is present.
- Run `npx astryx component Table --cwd apps/desktop` before using other props.
- The table sits inside the standard grouped surface radius (`rounded-card`) and hairline border. Do not add a second frame.

## Rules

- Right-align numbers and timestamps, `tabular-nums`.
- Truncate cells, with the full value in `title`.
- Bulk actions appear in a toolbar above, enabled by selection.
- Empty table: `ui-empty-state` or a quiet sentence, never an empty frame.
- No zebra stripes, no heavy header fill. Header text `text-[11.5px] font-medium text-muted-foreground`.
