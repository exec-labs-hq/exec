import { useRef } from 'react';
import { Icon, type IconType } from '@astryxdesign/core/Icon';

import { ChevronRightGlyph } from '../../../components/icons/index.js';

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
      className={`interactive-card group flex min-h-[126px] flex-col rounded-card border p-3.5 text-left shadow-inset-hairline outline-none transition-colors duration-(--duration-medium) ease-emphasized ${accent ? 'border-primary/30 bg-primary/[0.07]' : 'border-border bg-card/40'}`}
      onClick={onSelect}
    >
      <span className="flex w-full items-center justify-between gap-3">
        <span className={`flex h-7 w-7 items-center justify-center rounded-sm transition-colors duration-(--duration-fast) ${accent ? 'bg-primary/15 text-primary group-hover:bg-primary/20' : 'bg-muted text-muted-foreground group-hover:bg-accent group-hover:text-foreground'}`}>
          <Icon icon={glyph} size="xsm" color="inherit" />
        </span>
        <span className={`flex h-6 w-6 items-center justify-center rounded-sm transition-[background-color,color,transform] duration-(--duration-medium) group-hover:translate-x-0.5 ${accent ? 'text-primary group-hover:bg-primary/10' : 'text-muted-foreground group-hover:bg-muted group-hover:text-foreground'}`}>
          <Icon icon={ChevronRightGlyph} size="xsm" color="inherit" />
        </span>
      </span>
      <span className="mt-auto min-w-0 pt-4">
        <span className="block text-[13px] font-medium tracking-[-0.01em] text-foreground">{title}</span>
        <span className="mt-1.5 block max-w-[240px] text-[11.5px] leading-[17px] text-muted-foreground">{description}</span>
      </span>
    </button>
  );
}

export function CardGrid({ children }: { children: React.ReactNode }): React.JSX.Element {
  return <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">{children}</div>;
}

export function Panel({ title, hint, children }: {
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
  const rowRef = useRef<HTMLDivElement>(null);
  const Label = htmlFor ? 'label' : 'span';
  return (
    <div ref={rowRef} className="border-b border-border px-3.5 py-2.5 last:border-b-0">
      <div className={stacked ? 'min-w-0' : 'flex min-w-0 items-center justify-between gap-4'}>
        <div className="min-w-0">
          <Label
            htmlFor={htmlFor}
            className="block text-[12px] text-foreground"
            onClick={() => {
              if (htmlFor && !document.getElementById(htmlFor)) {
                rowRef.current?.querySelector<HTMLElement>('input, textarea')?.focus();
              }
            }}
          >
            {label}
          </Label>
          {hint && <p className="mt-0.5 max-w-[420px] text-[11px] text-muted-foreground">{hint}</p>}
        </div>
        {control && <div className="shrink-0">{control}</div>}
      </div>
      {children && <div className="mt-2.5">{children}</div>}
    </div>
  );
}
