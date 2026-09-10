/**
 * The shapes every Loop screen is built from.
 *
 * One file, because the index, the templates, the form and one Loop are the
 * same surface seen from four angles: if the header on one of them drifts by
 * two pixels from the others, the destination stops feeling like one place.
 *
 * Two rules are enforced here rather than left to each screen.
 *
 *   1. **One column.** Every Loop screen is the same centred measure, and the
 *      title, the controls, and the content share its left and right edges.
 *      Nothing sits against the window edge.
 *   2. **One radius.** Every interactive thing is `rounded-sm`, which is the
 *      same 9px element token the Astryx buttons use, and every surface is
 *      `rounded-card`. Mixed pill and element radii in one control strip is
 *      what made the old page look assembled rather than designed.
 *
 * Nothing here knows what a Loop is. These are presentational shells - no IPC,
 * no routing, no domain model - so a restyle can never change behaviour.
 */
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Icon, type IconType } from "@astryxdesign/core/Icon";
import { StatusDot, type StatusDotVariant } from "@astryxdesign/core/StatusDot";
import {
  ChevronRightGlyph,
  MoreGlyph,
  SearchGlyph,
} from "../../shared/icons.js";

/** The one measure. Three compact cards, with breathing room on both sides. */
export const COLUMN = "mx-auto w-full max-w-[920px] px-6";
/** The reading measure, for a form or one Loop. */
export const NARROW_COLUMN = "mx-auto w-full max-w-[680px] px-6";

/** A whole Loop screen: scrolls as one page, centred, never edge-to-edge. */
export function LoopsScreen({
  children,
}: {
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <div className="h-full min-h-0 overflow-auto bg-background">
      <div className="flex min-h-full flex-col pb-12 pt-7">{children}</div>
    </div>
  );
}

/**
 * The band at the top of every Loop screen.
 *
 * Title, one muted sentence, and nothing else at that weight. The actions do
 * not live here: they sit in the control strip below, on the same line as the
 * scopes, which is what keeps one row of chrome instead of two.
 */
export function LoopsHeader({
  eyebrow,
  title,
  subtitle,
}: {
  eyebrow?: React.ReactNode;
  title: React.ReactNode;
  subtitle?: React.ReactNode;
}): React.JSX.Element {
  return (
    <header className="mb-4">
      {eyebrow && (
        <div className="mb-1 flex min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground">
          {eyebrow}
        </div>
      )}
      <h1 className="text-[22px] font-semibold leading-tight tracking-[-0.02em] text-foreground">
        {title}
      </h1>
      {subtitle && (
        <p className="mt-1 text-[12.5px] text-muted-foreground">{subtitle}</p>
      )}
    </header>
  );
}

/** The control strip: scopes on the left, everything else pushed right. */
export function Toolbar({
  children,
}: {
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <div className="mb-3 flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
      {children}
    </div>
  );
}

/**
 * A choice in a set of choices.
 *
 * The count sits inside in a dimmer weight rather than in a badge: a badge
 * would read as a notification, and these are only totals.
 */
export function Pill({
  label,
  count,
  selected,
  onSelect,
  glyph,
  role = "tab",
}: {
  label: string;
  count?: number;
  selected: boolean;
  onSelect: () => void;
  glyph?: IconType;
  role?: "tab" | "radio";
}): React.JSX.Element {
  return (
    <button
      type="button"
      role={role}
      aria-selected={role === "tab" ? selected : undefined}
      aria-checked={role === "radio" ? selected : undefined}
      className={`inline-flex h-7 items-center gap-1.5 rounded-sm px-2.5 text-[11.5px] outline-none transition-colors duration-(--duration-fast) focus-visible:bg-accent ${
        selected
          ? "bg-accent text-foreground"
          : "text-muted-foreground hover:bg-muted hover:text-foreground"
      }`}
      onClick={onSelect}
    >
      {glyph && (
        <span className="flex shrink-0">
          <Icon icon={glyph} size="xsm" color="inherit" />
        </span>
      )}
      {label}
      {count !== undefined && (
        <span className="text-muted-foreground/70">{count}</span>
      )}
    </button>
  );
}

/** The set a choice belongs to, so the group semantics live in one place. */
export function PillGroup({
  label,
  children,
  role = "tablist",
}: {
  label: string;
  children: React.ReactNode;
  role?: "tablist" | "radiogroup";
}): React.JSX.Element {
  return (
    <div className="flex items-center gap-0.5" role={role} aria-label={label}>
      {children}
    </div>
  );
}

export function Divider(): React.JSX.Element {
  return <span aria-hidden="true" className="h-4 w-px shrink-0 bg-border" />;
}

/** A search field, the same height and radius as everything beside it. */
export function SearchField({
  value,
  onChange,
  placeholder,
  label,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  label: string;
}): React.JSX.Element {
  return (
    <label className="relative flex h-7 w-[180px] items-center rounded-sm border border-border bg-background px-2.5 transition-colors duration-(--duration-fast) focus-within:border-border-strong">
      <span className="pointer-events-none mr-2 flex shrink-0 text-muted-foreground">
        <Icon icon={SearchGlyph} size="xsm" color="inherit" />
      </span>
      <input
        type="search"
        aria-label={label}
        value={value}
        placeholder={placeholder}
        onChange={(event) => onChange(event.target.value)}
        className="min-w-0 flex-1 bg-transparent text-[11.5px] text-foreground outline-none placeholder:text-muted-foreground"
      />
    </label>
  );
}

/**
 * A state, said twice: once as a mark and once as a word.
 *
 * The dot is decorative because the word follows it, so a screen reader is not
 * made to read every state through a colour name.
 */
export function StatePill({
  variant,
  label,
  quiet,
}: {
  variant: StatusDotVariant;
  label: string;
  quiet?: boolean;
}): React.JSX.Element {
  return (
    <span
      className={`inline-flex min-w-0 shrink-0 items-center gap-1.5 rounded-sm text-[11px] ${
        quiet ? "text-muted-foreground" : "bg-muted px-1.5 py-0.5 text-foreground"
      }`}
    >
      <span aria-hidden="true" className="inline-flex">
        <StatusDot variant={variant} label={label} />
      </span>
      <span className="truncate">{label}</span>
    </span>
  );
}

/** The separator between facts on one line. Never a comma: a Project name can
 *  contain one, and then the line reads as a list of the wrong things. */
export function Dot(): React.JSX.Element {
  return <span className="px-1 text-muted-foreground/50">·</span>;
}

/** A quiet heading over a section of a page. */
export function SectionHeading({
  title,
  children,
}: {
  title: string;
  children?: React.ReactNode;
}): React.JSX.Element {
  return (
    <div className="mb-2.5 flex items-center justify-between gap-4">
      <h2 className="text-[13.5px] font-medium tracking-[-0.01em] text-foreground">
        {title}
      </h2>
      {children}
    </div>
  );
}

/**
 * One of the ways to start.
 *
 * Three of these replace an empty page that said "no Loops yet", which told a
 * person the one thing they already knew and none of the things they needed.
 * The first is `accent`, because when every option is equally quiet a person
 * has to read all three before they can begin.
 */
export function StartCard({
  glyph,
  title,
  description,
  accent,
  onSelect,
}: {
  glyph: IconType;
  title: string;
  description: string;
  accent?: boolean;
  onSelect: () => void;
}): React.JSX.Element {
  return (
    <button
      type="button"
      className={`group flex min-h-[126px] flex-col rounded-card border p-3.5 text-left shadow-inset-hairline outline-none transition-[background-color,border-color,box-shadow,transform] duration-(--duration-medium) ease-emphasized hover:-translate-y-0.5 hover:shadow-panel focus-visible:border-primary ${
        accent
          ? "border-primary/30 bg-primary/[0.07] hover:border-primary/50 hover:bg-primary/10"
          : "border-border bg-card/40 hover:border-border-strong hover:bg-card"
      }`}
      onClick={onSelect}
    >
      <span className="flex w-full items-start justify-between gap-3">
        <span
          className={`flex h-7 w-7 items-center justify-center rounded-sm transition-colors duration-(--duration-fast) ${
            accent
              ? "bg-primary/15 text-primary group-hover:bg-primary/20"
              : "bg-muted text-muted-foreground group-hover:bg-accent group-hover:text-foreground"
          }`}
        >
          <Icon icon={glyph} size="xsm" color="inherit" />
        </span>
        <span
          className={`flex h-6 w-6 items-center justify-center rounded-sm transition-[background-color,color,transform] duration-(--duration-medium) group-hover:translate-x-0.5 ${
            accent
              ? "text-primary group-hover:bg-primary/10"
              : "text-muted-foreground group-hover:bg-muted group-hover:text-foreground"
          }`}
        >
          <Icon icon={ChevronRightGlyph} size="xsm" color="inherit" />
        </span>
      </span>
      <span className="mt-auto min-w-0 pt-4">
        <span className="block text-[13px] font-medium tracking-[-0.01em] text-foreground">
          {title}
        </span>
        <span className="mt-1.5 block max-w-[240px] text-[11.5px] leading-[17px] text-muted-foreground">
          {description}
        </span>
      </span>
    </button>
  );
}

/** The three-across grid the start cards and the templates share. */
export function CardGrid({
  children,
}: {
  children: React.ReactNode;
}): React.JSX.Element {
  return <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">{children}</div>;
}

/**
 * A grouped band of settings.
 *
 * Grouping is what carries hierarchy on the form. Without it every field is
 * equally important, which is the same as none of them being important.
 */
export function Panel({
  title,
  hint,
  children,
}: {
  title: string;
  hint?: string;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <section className="overflow-hidden rounded-card border border-border bg-card/40">
      <div className="px-3.5 pb-2.5 pt-3">
        <h2 className="text-[12.5px] font-medium text-foreground">{title}</h2>
        {hint && <p className="mt-0.5 text-[11px] text-muted-foreground">{hint}</p>}
      </div>
      <div className="border-t border-border">{children}</div>
    </section>
  );
}

/**
 * One row inside a panel: what it is on the left, the control on the right.
 *
 * `stacked` is for values too long to sit beside a label - an objective, a
 * calendar - where squeezing the control into the right half would make both
 * halves unreadable.
 */
export function PanelRow({
  label,
  hint,
  control,
  children,
  stacked,
  htmlFor,
}: {
  label: string;
  hint?: string;
  control?: React.ReactNode;
  children?: React.ReactNode;
  stacked?: boolean;
  htmlFor?: string;
}): React.JSX.Element {
  const Label = htmlFor ? "label" : "span";
  return (
    <div className="border-b border-border px-3.5 py-2.5 last:border-b-0">
      <div
        className={
          stacked ? "min-w-0" : "flex min-w-0 items-center justify-between gap-4"
        }
      >
        <div className="min-w-0">
          <Label htmlFor={htmlFor} className="block text-[12px] text-foreground">
            {label}
          </Label>
          {hint && (
            <p className="mt-0.5 max-w-[420px] text-[11px] text-muted-foreground">
              {hint}
            </p>
          )}
        </div>
        {control && <div className="shrink-0">{control}</div>}
      </div>
      {children && <div className="mt-2.5">{children}</div>}
    </div>
  );
}

/** A fact: a small label with a value under it. Used in strips, never in cards. */
export function Fact({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <div className="min-w-0">
      <p className="text-[10px] uppercase tracking-[0.06em] text-muted-foreground">
        {label}
      </p>
      <div className="mt-1 truncate text-[12.5px] text-foreground">{children}</div>
    </div>
  );
}

export interface MenuItem {
  id: string;
  label: string;
  description?: string;
  glyph?: IconType;
  destructive?: boolean;
  onSelect: () => void;
}

/**
 * A menu hung off a control.
 */
function Menu({
  items,
  anchor,
  label,
  width,
  onClose,
}: {
  items: MenuItem[];
  anchor: React.RefObject<HTMLElement | null>;
  label: string;
  width: number;
  onClose: () => void;
}): React.JSX.Element {
  const menu = useRef<HTMLDivElement>(null);

  useEffect(() => {
    menu.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
    const close = (event: PointerEvent): void => {
      const target = event.target as Node;
      if (!menu.current?.contains(target) && !anchor.current?.contains(target)) {
        onClose();
      }
    };
    window.addEventListener("pointerdown", close);
    return () => window.removeEventListener("pointerdown", close);
  }, [anchor, onClose]);

  const box = anchor.current?.getBoundingClientRect();

  return createPortal(
    <div
      ref={menu}
      role="menu"
      aria-label={label}
      className="fixed z-[80] overflow-hidden rounded-card border border-border bg-card p-1 shadow-floating"
      style={{
        width,
        top: (box?.bottom ?? 0) + 6,
        left: Math.max(8, (box?.right ?? width + 8) - width),
      }}
      onKeyDown={(event) => {
        const entries = [
          ...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
        ];
        const index = entries.indexOf(document.activeElement as HTMLButtonElement);
        if (event.key === "Escape") {
          event.preventDefault();
          onClose();
          anchor.current?.focus();
        } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          const delta = event.key === "ArrowDown" ? 1 : -1;
          entries[(index + delta + entries.length) % entries.length]?.focus();
        }
      }}
    >
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          role="menuitem"
          className={`flex w-full items-start gap-2 rounded-sm px-2 py-1.5 text-left outline-none transition-colors duration-(--duration-fast) hover:bg-muted focus-visible:bg-muted ${
            item.destructive ? "text-destructive" : "text-foreground"
          }`}
          onClick={() => {
            onClose();
            item.onSelect();
          }}
        >
          {item.glyph && (
            <span className="mt-0.5 flex shrink-0 text-muted-foreground">
              <Icon icon={item.glyph} size="xsm" color="inherit" />
            </span>
          )}
          <span className="min-w-0">
            <span className="block text-[12px]">{item.label}</span>
            {item.description && (
              <span className="mt-0.5 block text-[11px] text-muted-foreground">
                {item.description}
              </span>
            )}
          </span>
        </button>
      ))}
    </div>,
    document.body,
  );
}

/** The actions that are not the point of the page. */
export function OverflowMenu({
  label,
  items,
}: {
  label: string;
  items: MenuItem[];
}): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        ref={anchor}
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        className="flex h-7 w-7 items-center justify-center rounded-sm border border-border text-muted-foreground outline-none transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground focus-visible:border-border-strong"
        onClick={() => setOpen((value) => !value)}
      >
        <Icon icon={MoreGlyph} size="xsm" color="inherit" />
      </button>
      {open && (
        <Menu
          items={items}
          anchor={anchor}
          label={label}
          width={200}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

/**
 * An anchored popover for a compact editor.
 *
 * Portalled and fixed, because the schedule editor sits inside a scrolling
 * column and an absolutely positioned panel would be clipped by it.
 */
export function AnchoredPopover({
  open,
  anchor,
  label,
  width,
  onClose,
  children,
}: {
  open: boolean;
  anchor: React.RefObject<HTMLElement | null>;
  label: string;
  width: number;
  onClose: () => void;
  children: React.ReactNode;
}): React.JSX.Element | null {
  const panel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent): void => {
      const target = event.target as Node;
      if (!panel.current?.contains(target) && !anchor.current?.contains(target)) {
        onClose();
      }
    };
    window.addEventListener("pointerdown", close);
    return () => window.removeEventListener("pointerdown", close);
  }, [anchor, onClose, open]);

  if (!open) return null;
  const box = anchor.current?.getBoundingClientRect();
  const top = (box?.bottom ?? 0) + 6;
  const left = Math.min(
    Math.max(8, box?.left ?? 8),
    Math.max(8, window.innerWidth - width - 8),
  );

  return createPortal(
    <div
      ref={panel}
      role="dialog"
      aria-label={label}
      className="fixed z-[80] rounded-card border border-border bg-card shadow-floating"
      style={{ width, top, left }}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        onClose();
      }}
    >
      {children}
    </div>,
    document.body,
  );
}
