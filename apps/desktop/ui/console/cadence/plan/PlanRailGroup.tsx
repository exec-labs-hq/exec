/**
 * One named, collapsible section of the plan rail.
 *
 * Every group in the rail is this component, so the rail can never grow two
 * header bars at different heights again. Rows inside a group share a fixed
 * label column, which is what makes the values line up on one vertical edge.
 *
 * Groups wrapped in a `PlanRailAccordion` share one open slot, so opening
 * Comments collapses AI Reviews without the two knowing about each other. That
 * slot is deliberately not persisted: a long column is opened to read one
 * thing, and reopening the plan should start from the quiet, collapsed rail
 * rather than whatever was left expanded days ago.
 *
 * A group outside an accordion keeps its own remembered state: Properties is a
 * short, fixed block of plan facts, so it stays put while the columns take
 * turns below it.
 */
import { createContext, useContext, useEffect, useId, useRef, useState } from "react";
import { Icon } from "@astryxdesign/core/Icon";
import { ChevronDownGlyph, ChevronRightGlyph } from "../../../shared/icons.js";

/** Per-group open flags, for groups that are not part of an accordion. */
const STORAGE_KEY = "exec.plan.rail.open";

function readMap(key: string): Record<string, unknown> {
  try {
    const raw = window.localStorage.getItem(key);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : {};
  } catch {
    return {};
  }
}

function writeMap(key: string, field: string, value: string | boolean | null): void {
  try {
    window.localStorage.setItem(key, JSON.stringify({ ...readMap(key), [field]: value }));
  } catch {
    // Persistence is a convenience only; the group still expands or collapses.
  }
}

/** Explicit per-group expansion state for a standalone group. */
function readOpen(storageKey: string, defaultOpen: boolean): boolean {
  const value = readMap(STORAGE_KEY)[storageKey];
  return typeof value === "boolean" ? value : defaultOpen;
}

type RailAccordion = {
  openKey: string | null;
  fillAvailable: boolean;
  /** Opens this group, which closes whichever group was open. */
  open: (storageKey: string) => void;
  /** Opens this group, or closes it and leaves the rail with none open. */
  toggle: (storageKey: string) => void;
};

const RailAccordionContext = createContext<RailAccordion | null>(null);

export function PlanRailAccordion({
  defaultOpenKey = null,
  keepOneOpen = false,
  fillAvailable = false,
  className = "",
  children,
}: {
  /** The group that is open when the rail is first shown. */
  defaultOpenKey?: string | null;
  /**
   * Refuse to collapse to nothing: pressing the open group's own heading leaves
   * it open rather than emptying the rail.
   *
   * Opt-in, because the Canvas rail wants the opposite. There, Comments and AI
   * Reviews are long columns opened to read one thing and closing both to get
   * the plan facts back is the point. A short rail with three small groups has
   * no such payoff, and an all-collapsed state there is just a dead panel.
   */
  keepOneOpen?: boolean;
  /** Makes every open group own and scroll the available rail height. */
  fillAvailable?: boolean;
  /** Flex layout supplied by the narrow rail that owns this accordion. */
  className?: string;
  children: React.ReactNode;
}): React.JSX.Element {
  const [openKey, setOpenKey] = useState<string | null>(defaultOpenKey);

  return (
    <RailAccordionContext.Provider
      value={{
        openKey,
        fillAvailable,
        open: (storageKey) => setOpenKey(storageKey),
        toggle: (storageKey) => setOpenKey(
          openKey === storageKey ? (keepOneOpen ? storageKey : null) : storageKey,
        ),
      }}
    >
      <div className={className}>{children}</div>
    </RailAccordionContext.Provider>
  );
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
  /** Stable identity, scoped to this plan rather than the visible title. */
  storageKey: string;
  title: string;
  /** Right-aligned summary shown in the header, e.g. "4 of 9". */
  meta?: React.ReactNode;
  /** Only meaningful outside an accordion, where this group owns its state. */
  defaultOpen?: boolean;
  /**
   * Let an open accordion group own the remaining rail height and scroll its
   * own content. This is for the workspace plan list only: the Canvas rail
   * keeps its ordinary measured disclosures.
   */
  fillAvailable?: boolean;
  /**
   * A monotonic counter. Each increment expands this group, scrolls it into
   * view, and moves focus to its heading. A counter rather than a boolean, so
   * a second request after a manual collapse still reveals the group.
   */
  revealSignal?: number;
  children: React.ReactNode;
}): React.JSX.Element {
  const accordion = useContext(RailAccordionContext);
  // Read during the initializer so a persisted standalone group never paints
  // open and visibly collapses on mount.
  const [standaloneOpen, setStandaloneOpen] = useState(() => readOpen(storageKey, defaultOpen));
  const open = accordion ? accordion.openKey === storageKey : standaloneOpen;
  const regionId = useId();
  const headingRef = useRef<HTMLButtonElement | null>(null);
  // The reveal is a one-shot request keyed by the counter, so it reads the
  // current accordion rather than re-running when the callback identity changes.
  const openRef = useRef<() => void>(() => undefined);
  openRef.current = () => {
    if (accordion) {
      accordion.open(storageKey);
      return;
    }
    setStandaloneOpen(true);
    writeMap(STORAGE_KEY, storageKey, true);
  };

  const toggle = (): void => {
    if (accordion) {
      accordion.toggle(storageKey);
      return;
    }
    const next = !standaloneOpen;
    setStandaloneOpen(next);
    writeMap(STORAGE_KEY, storageKey, next);
  };

  useEffect(() => {
    if (revealSignal === 0) return;
    openRef.current();
    const heading = headingRef.current;
    if (!heading) return;
    heading.scrollIntoView?.({ block: "nearest" });
    heading.focus();
  }, [revealSignal, storageKey]);

  const fillsAvailableSpace = fillAvailable || accordion?.fillAvailable === true;
  const fillsRail = fillsAvailableSpace && open;

  return (
    <section className={`${fillsRail ? "flex min-h-0 flex-1 flex-col" : "shrink-0"} border-b border-border`}>
      <h2>
        <button
          ref={headingRef}
          type="button"
          aria-expanded={open}
          aria-controls={regionId}
          onClick={toggle}
          className="flex h-9 w-full items-center gap-1.5 px-3 type-hint normal-case tracking-normal font-medium text-muted-foreground transition-colors duration-(--duration-fast) hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
        >
          <Icon icon={open ? ChevronDownGlyph : ChevronRightGlyph} size="xsm" color="inherit" />
          <span className="min-w-0 flex-1 truncate text-left">{title}</span>
          {meta}
        </button>
      </h2>
      {fillsAvailableSpace ? (
        <div
          id={regionId}
          aria-hidden={!open}
          inert={!open}
          className={open ? "min-h-0 flex-1 overflow-y-auto" : "hidden"}
        >
          <div className="px-3 pb-3">{children}</div>
        </div>
      ) : (
        <div
          id={regionId}
          aria-hidden={!open}
          inert={!open}
          className={
            "grid transition-[grid-template-rows] duration-(--duration-medium) ease-emphasized "
            + (open ? "grid-rows-[1fr]" : "grid-rows-[0fr]")
          }
        >
          <div className="min-h-0 overflow-hidden">
            <div
              className={
                "px-3 pb-3 transition-opacity duration-(--duration-medium) "
                + (open ? "opacity-100" : "opacity-0")
              }
            >
              {children}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

/**
 * A `label` / `value` row. The label column is fixed so values share an edge.
 *
 * The column is sized to the longest label the rail actually uses rather than
 * to a round number. Reserving width for labels that are not there is what
 * makes a dense panel read as a sparse one.
 */
export function PlanRailRow({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <div className="flex min-h-[26px] items-center gap-2 type-caption">
      <span className="w-[68px] shrink-0 truncate text-muted-foreground">{label}</span>
      <div className="flex min-w-0 flex-1 items-center gap-1.5 text-foreground">{children}</div>
    </div>
  );
}

/**
 * A static, semantic subsection within a collapsible rail group.
 *
 * Separation is space, not a rule. A divider plus padding on both sides of it
 * cost 24px and a line to say what 14px of quiet says just as clearly, and in a
 * 300px column that reads as the panel falling apart into fragments.
 */
export function PlanRailSubsection({
  title,
  meta,
  children,
}: {
  title: string;
  meta?: React.ReactNode;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <section className="mt-3.5">
      <div className="mb-1 flex h-4 items-center gap-2">
        <h3 className="min-w-0 flex-1 truncate type-hint normal-case tracking-normal font-medium text-muted-foreground">{title}</h3>
        {meta}
      </div>
      {children}
    </section>
  );
}

/** The one muted sentence an empty group shows instead of hiding or art. */
export function PlanRailEmpty({ children }: { children: React.ReactNode }): React.JSX.Element {
  return <p className="py-1 type-caption leading-[1.5] text-muted-foreground">{children}</p>;
}
