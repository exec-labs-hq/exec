import { ArrowUpRight, FileCheck, RotateCcw, Settings, Undo2, X, type LucideIcon } from 'lucide-react';
import type { OperationAction, OperationActionKind } from '../model/operation-status.js';

const ICONS: Record<OperationActionKind, LucideIcon> = {
  open: ArrowUpRight, close: X, retry: RotateCcw, settings: Settings, keep: FileCheck, undo: Undo2,
};

/** Icon-only actions at the end of the row. They appear on hover or focus unless `always` is set. */
export function ComposerOperationActions({ actions, always }: { actions: readonly OperationAction[]; always: boolean }) {
  if (actions.length === 0) return null;
  return <div className={'flex shrink-0 items-center gap-0.5 transition-opacity duration-(--duration-fast) '
    + 'focus-within:opacity-100 group-hover/row:opacity-100 ' + (always ? 'opacity-100' : 'opacity-0')}>
    {actions.map(({ kind, label, onClick }) => {
      const Glyph = ICONS[kind];
      return <button key={kind} type="button" onClick={onClick} aria-label={label} title={label}
        className="flex size-6 items-center justify-center rounded-sm text-muted-foreground outline-none transition-colors duration-(--duration-fast) interactive-surface focus-visible:ring-2 focus-visible:ring-ring">
        <Glyph aria-hidden="true" className="size-3.5" strokeWidth={1.75} />
      </button>;
    })}
  </div>;
}
