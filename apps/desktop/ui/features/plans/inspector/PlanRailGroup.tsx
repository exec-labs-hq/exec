import { createContext, useContext, useEffect, useId, useRef, useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { ChevronDownGlyph, ChevronRightGlyph } from '../../../components/icons/index.js';

const STORAGE_KEY = 'exec.plan.rail.open';

function readMap(key: string): Record<string, unknown> {
  try {
    const raw = window.localStorage.getItem(key);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown> : {};
  } catch { return {}; }
}

function writeMap(key: string, field: string, value: string | boolean | null): void {
  try { window.localStorage.setItem(key, JSON.stringify({ ...readMap(key), [field]: value })); }
  catch { /* Persistence is a convenience only; the group still expands or collapses. */ }
}

function readOpen(storageKey: string, defaultOpen: boolean): boolean {
  const value = readMap(STORAGE_KEY)[storageKey];
  return typeof value === 'boolean' ? value : defaultOpen;
}

type RailAccordion = {
  openKey: string | null;
  fillAvailable: boolean;
  open: (storageKey: string) => void;
  toggle: (storageKey: string) => void;
};

const RailAccordionContext = createContext<RailAccordion | null>(null);

export function PlanRailAccordion({
  defaultOpenKey = null,
  keepOneOpen = false,
  fillAvailable = false,
  className = '',
  children,
}: {
  defaultOpenKey?: string | null;
  keepOneOpen?: boolean;
  fillAvailable?: boolean;
  className?: string;
  children: React.ReactNode;
}): React.JSX.Element {
  const [openKey, setOpenKey] = useState<string | null>(defaultOpenKey);
  return <RailAccordionContext.Provider value={{
    openKey,
    fillAvailable,
    open: (storageKey) => setOpenKey(storageKey),
    toggle: (storageKey) => setOpenKey(openKey === storageKey ? (keepOneOpen ? storageKey : null) : storageKey),
  }}><div className={className}>{children}</div></RailAccordionContext.Provider>;
}

export function PlanRailGroup({
  storageKey,
  title,
  meta,
  defaultOpen = true,
  revealSignal = 0,
  fillAvailable = false,
  children,
}: {
  storageKey: string;
  title: string;
  meta?: React.ReactNode;
  defaultOpen?: boolean;
  fillAvailable?: boolean;
  revealSignal?: number;
  children: React.ReactNode;
}): React.JSX.Element {
  const accordion = useContext(RailAccordionContext);
  const [standaloneOpen, setStandaloneOpen] = useState(() => readOpen(storageKey, defaultOpen));
  const open = accordion ? accordion.openKey === storageKey : standaloneOpen;
  const regionId = useId();
  const headingRef = useRef<HTMLButtonElement | null>(null);
  const openRef = useRef<() => void>(() => undefined);
  openRef.current = () => {
    if (accordion) { accordion.open(storageKey); return; }
    setStandaloneOpen(true);
    writeMap(STORAGE_KEY, storageKey, true);
  };
  const toggle = (): void => {
    if (accordion) { accordion.toggle(storageKey); return; }
    const next = !standaloneOpen;
    setStandaloneOpen(next);
    writeMap(STORAGE_KEY, storageKey, next);
  };
  useEffect(() => {
    if (revealSignal === 0) return;
    openRef.current();
    const heading = headingRef.current;
    if (!heading) return;
    heading.scrollIntoView?.({ block: 'nearest' });
    heading.focus();
  }, [revealSignal, storageKey]);
  const fillsAvailableSpace = fillAvailable || accordion?.fillAvailable === true;
  const fillsRail = fillsAvailableSpace && open;
  const body = <div className="px-3 pb-3">{children}</div>;
  return <section className={`${fillsRail ? 'flex min-h-0 flex-1 flex-col' : 'shrink-0'} border-b border-border`}>
    <h2><button ref={headingRef} type="button" aria-expanded={open} aria-controls={regionId} onClick={toggle}
      className="flex h-9 w-full items-center gap-1.5 px-3 type-hint normal-case tracking-normal font-medium text-muted-foreground transition-colors duration-(--duration-fast) hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70">
      <Icon icon={open ? ChevronDownGlyph : ChevronRightGlyph} size="xsm" color="inherit" />
      <span className="min-w-0 flex-1 truncate text-left">{title}</span>{meta}
    </button></h2>
    {fillsAvailableSpace ? <div id={regionId} aria-hidden={!open} inert={!open}
      className={open ? 'min-h-0 flex-1 overflow-y-auto' : 'hidden'}>{body}</div> :
      <div id={regionId} aria-hidden={!open} inert={!open}
        className={'grid transition-[grid-template-rows] duration-(--duration-medium) ease-emphasized ' + (open ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]')}>
        <div className="min-h-0 overflow-hidden"><div className={'px-3 pb-3 transition-opacity duration-(--duration-medium) ' + (open ? 'opacity-100' : 'opacity-0')}>{children}</div></div>
      </div>}
  </section>;
}

export function PlanRailRow({ label, children }: { label: string; children: React.ReactNode }): React.JSX.Element {
  return <div className="flex min-h-[26px] items-center gap-2 type-caption"><span className="w-[68px] shrink-0 truncate text-muted-foreground">{label}</span><div className="flex min-w-0 flex-1 items-center gap-1.5 text-foreground">{children}</div></div>;
}

export function PlanRailSubsection({ title, meta, children }: { title: string; meta?: React.ReactNode; children: React.ReactNode }): React.JSX.Element {
  return <section className="mt-3.5"><div className="mb-1 flex h-4 items-center gap-2"><h3 className="min-w-0 flex-1 truncate type-hint normal-case tracking-normal font-medium text-muted-foreground">{title}</h3>{meta}</div>{children}</section>;
}

export function PlanRailEmpty({ children }: { children: React.ReactNode }): React.JSX.Element {
  return <p className="py-1 type-caption leading-[1.5] text-muted-foreground">{children}</p>;
}
