import { useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { ChevronDownGlyph, EndGlyph, ExpandComposerGlyph, NewGlyph } from '../../shared/icons.js';
import { appendTerminalSlot, type TerminalSlot } from './terminal-sessions.js';
import { createTerminalSessionId, TerminalPane, terminalOwner } from './TerminalPane.js';

export interface TerminalStripProps {
  threadId: string;
  cwd: string;
  openRequest: { id: number; cwd: string } | null;
  expandedSlotIds: ReadonlySet<string>;
  onExpand: (slotId: string, title: string, cwd: string) => void;
}

function terminalTitle(cwd: string): string {
  return (cwd.replace(/\\/g, '/').replace(/\/+$/, '').split('/').filter(Boolean).at(-1) ?? 'terminal').toLowerCase();
}

export function TerminalStrip({ threadId, cwd, openRequest, expandedSlotIds, onExpand }: TerminalStripProps): React.JSX.Element {
  const [slots, setSlots] = useState<TerminalSlot[]>(() => [{ id: createTerminalSessionId(), title: 1, cwd }]);
  const [activeSlotId, setActiveSlotId] = useState(() => slots[0]!.id);
  const [collapsed, setCollapsed] = useState(true);
  const [height, setHeight] = useState(280);
  const handledOpenRequestId = useRef(0);
  const active = useMemo(() => slots.find((slot) => slot.id === activeSlotId) ?? slots[0]!, [activeSlotId, slots]);

  useEffect(() => {
    slots.forEach((slot) => terminalOwner.retain(threadId, slot.id, slot.cwd));
    return () => { slots.forEach((slot) => terminalOwner.release(threadId, slot.id)); };
  }, [slots, threadId]);

  const add = (terminalCwd = cwd): void => {
    setSlots((current) => {
      const next = appendTerminalSlot(current, createTerminalSessionId(), terminalCwd);
      setActiveSlotId(next.at(-1)!.id);
      return next;
    });
    setCollapsed(false);
  };

  useEffect(() => {
    if (!openRequest || openRequest.id === handledOpenRequestId.current) return;
    handledOpenRequestId.current = openRequest.id;
    add(openRequest.cwd);
  }, [openRequest]);

  const remove = (id: string): void => {
    setSlots((current) => {
      if (current.length <= 1) return current;
      const next = current.filter((slot) => slot.id !== id);
      setActiveSlotId((selected) => selected === id ? next.at(-1)!.id : selected);
      return next;
    });
  };

  return (
    <div className="relative flex shrink-0 flex-col border-t border-border">
      {!collapsed && <div role="separator" aria-orientation="horizontal" aria-label="Resize terminal panel" onPointerDown={(event) => {
        event.preventDefault();
        const move = (next: PointerEvent) => setHeight(Math.min(560, Math.max(120, window.innerHeight - next.clientY - 72)));
        const stop = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', stop); };
        window.addEventListener('pointermove', move); window.addEventListener('pointerup', stop);
      }} className="absolute -top-[3px] left-0 z-20 h-1.5 w-full cursor-row-resize" />}
      <div className="flex h-8 shrink-0 items-center gap-1 border-b border-border bg-sidebar px-2">
        <button type="button" onClick={() => setCollapsed((value) => !value)} aria-label={collapsed ? 'Expand terminal' : 'Collapse terminal'} aria-expanded={!collapsed} className="flex h-6 w-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground">
          <span className={'flex transition-transform duration-(--duration-fast) ' + (collapsed ? 'rotate-180' : '')}><Icon icon={ChevronDownGlyph} size="xsm" color="inherit" /></span>
        </button>
        <div className="flex min-w-0 flex-1 items-center gap-4 overflow-x-auto overflow-y-hidden [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {slots.map((slot) => <div key={slot.id} className={'group/term relative flex shrink-0 items-center whitespace-nowrap rounded-sm py-1 text-[12.5px] transition-colors duration-(--duration-fast) ' + (active.id === slot.id ? 'font-medium text-foreground' : 'text-muted-foreground hover:text-foreground')}>
            <button type="button" onClick={() => { setActiveSlotId(slot.id); setCollapsed(false); }} className="whitespace-nowrap px-1 outline-none">Terminal {slot.title}</button>
            {slots.length > 1 && <button type="button" aria-label={`Close Terminal ${slot.title}`} title="Close terminal" onClick={() => remove(slot.id)} className="absolute right-0 top-1/2 flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded bg-sidebar text-muted-foreground opacity-0 outline-none transition-[opacity,color] duration-(--duration-fast) hover:text-foreground group-hover/term:opacity-100 focus-visible:opacity-100"><Icon icon={EndGlyph} size="xsm" color="inherit" /></button>}
            {active.id === slot.id && <span className="absolute -bottom-1.5 left-1 right-1 h-0.5 rounded-full bg-act" />}
          </div>)}
        </div>
        <button type="button" aria-label="New terminal" title="New terminal" onClick={() => add()} className="flex h-6 w-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground"><Icon icon={NewGlyph} size="xsm" color="inherit" /></button>
      </div>
      {!collapsed && <div className="relative overflow-hidden" style={{ height }}>
        {expandedSlotIds.has(active.id) ? <div className="flex h-full items-center justify-center px-4 text-center text-[12.5px] text-muted-foreground">Open in center</div> : <TerminalPane slotId={active.id} threadId={threadId} cwd={active.cwd} active />}
        <button type="button" aria-label="Expand active terminal" title="Open in center" onClick={() => onExpand(active.id, terminalTitle(active.cwd), active.cwd)} className="absolute bottom-2 right-2 z-10 flex h-7 w-7 items-center justify-center rounded-sm border border-border bg-sidebar/90 text-muted-foreground outline-none transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground"><Icon icon={ExpandComposerGlyph} size="xsm" color="inherit" /></button>
      </div>}
    </div>
  );
}
