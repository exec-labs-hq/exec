import { Icon } from '@astryxdesign/core/Icon';
import { useState } from 'react';

import { ChevronRightGlyph, OpenRefGlyph } from '../../../components/icons/index.js';
import type { PlanBoardItem, PlanFile } from '../model/plan-board.js';
import { planFileTitle } from '../model/plan-presentation.js';

/** The file a person most likely wants to see: the first with open items. */
function firstOpenFile(files: readonly PlanFile[]): string | null {
  return files.find((file) => file.checklist !== null && file.checklist.done < file.checklist.total)?.name ?? null;
}

/**
 * The agent-managed checklist, one collapsible group per file. It mirrors the
 * Markdown and is never a control: items cannot be checked from here. The
 * open icon on a group row opens that file in the plan modal.
 */
export function PlanCardChecklist({
  id,
  item,
  onOpenFile,
}: {
  id: string;
  item: PlanBoardItem;
  onOpenFile: (fileName: string) => void;
}): React.JSX.Element {
  const groups = item.files.filter((file) => file.checklist !== null);
  const [open, setOpen] = useState<ReadonlySet<string>>(() => {
    const first = firstOpenFile(groups);
    return new Set(first === null ? [] : [first]);
  });
  const toggle = (name: string): void => setOpen((current) => {
    const next = new Set(current);
    if (!next.delete(name)) next.add(name);
    return next;
  });

  return (
    <div id={id} data-plan-checklist className="kanban-scroller max-h-[280px] overflow-y-auto border-t border-border/60 py-1.5">
      {groups.map((file) => {
        const list = file.checklist!;
        const expanded = open.has(file.name);
        const title = planFileTitle(file);
        const itemsId = `${id}-${file.name}`;
        return (
          <section key={file.name} aria-label={`${title} checklist`}>
            <div className="group/row flex items-center pr-2">
              <button
                type="button"
                data-plan-checklist-group
                aria-expanded={expanded}
                aria-controls={itemsId}
                onClick={() => toggle(file.name)}
                className="interactive-surface flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 py-1.5 pl-3 text-left text-[12px] leading-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
              >
                <span aria-hidden="true" className={`flex shrink-0 text-muted-foreground transition-transform duration-(--duration-fast) ${expanded ? 'rotate-90' : ''}`}>
                  <Icon icon={ChevronRightGlyph} size="xsm" color="inherit" />
                </span>
                <span className="shrink-0 font-medium text-foreground">{file.label}</span>
                {file.topic !== null && <span className="min-w-0 truncate text-muted-foreground">{file.topic}</span>}
                <span className="ml-auto shrink-0 pl-2 text-[11.5px] tabular-nums text-muted-foreground">{`${list.done}/${list.total}`}</span>
              </button>
              <button
                type="button"
                data-plan-checklist-open
                aria-label={`Open ${title}`}
                title={`Open ${title}`}
                onClick={() => onOpenFile(file.name)}
                className="ml-1 flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-compact-control text-muted-foreground opacity-0 transition-opacity duration-(--duration-fast) interactive-surface hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70 group-hover/row:opacity-100"
              >
                <Icon icon={OpenRefGlyph} size="xsm" color="inherit" />
              </button>
            </div>
            {expanded && (
              <ul id={itemsId} className="m-0 list-none pb-1 pl-0">
                {list.items.map((entry) => (
                  <li key={entry.id} data-plan-checklist-item className="flex items-start gap-2 py-1 pl-[30px] pr-3 text-[12px] leading-4">
                    {/* The same read-only check the rendered plan file uses. */}
                    <span aria-hidden="true" className="exec-doc-check shrink-0" data-checked={entry.done} />
                    <span className={entry.done ? 'min-w-0 text-muted-foreground' : 'min-w-0 text-foreground'}>
                      <span className="sr-only">{entry.done ? 'Done: ' : 'Not done: '}</span>
                      {entry.text}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        );
      })}
    </div>
  );
}
