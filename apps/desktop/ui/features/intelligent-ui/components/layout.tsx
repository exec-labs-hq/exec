import type { ReactNode } from 'react';

import { InCardContext } from './surface-context.js';
import { TONE_TEXT, gapClass, oneOf, text, tone, type Props } from './props.js';

const ALIGN_CLASS = { start: 'items-start', center: 'items-center', end: 'items-end', stretch: 'items-stretch' } as const;
const JUSTIFY_CLASS = { start: 'justify-start', center: 'justify-center', end: 'justify-end', between: 'justify-between' } as const;
const CARD_BORDER = {
  default: 'border-border', muted: 'border-border', accent: 'border-primary/40',
  success: 'border-success/40', warning: 'border-warning/40', danger: 'border-destructive/40',
} as const;

export function Stack({ props, children }: { props: Props; children: ReactNode }): React.JSX.Element {
  const align = oneOf(props.align, ['start', 'center', 'end', 'stretch'] as const, 'stretch');
  return <div className={`flex min-w-0 flex-col ${gapClass(props.gap, 2)} ${ALIGN_CLASS[align]}`}>{children}</div>;
}

export function Row({ props, children }: { props: Props; children: ReactNode }): React.JSX.Element {
  const align = oneOf(props.align, ['start', 'center', 'end', 'stretch'] as const, 'center');
  const justify = oneOf(props.justify, ['start', 'center', 'end', 'between'] as const, 'start');
  const wrap = props.wrap === false ? '' : 'flex-wrap';
  return <div className={`flex min-w-0 ${wrap} ${gapClass(props.gap, 2)} ${ALIGN_CLASS[align]} ${JUSTIFY_CLASS[justify]}`}>{children}</div>;
}

export function Grid({ props, children }: { props: Props; children: ReactNode }): React.JSX.Element {
  const columns = Math.min(4, Math.max(1, Math.round(typeof props.columns === 'number' ? props.columns : 2)));
  return (
    <div className={`grid min-w-0 ${gapClass(props.gap, 2)}`} style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
      {children}
    </div>
  );
}

export function Card({ props, children }: { props: Props; children: ReactNode }): React.JSX.Element {
  const title = text(props.title);
  const description = text(props.description);
  return (
    <section className={`flex min-w-0 flex-col gap-2.5 rounded-card border bg-card p-3 ${CARD_BORDER[tone(props.tone)]}`} aria-label={title || undefined}>
      {(title || description) && (
        <header className="flex min-w-0 flex-col gap-0.5">
          {title && <h4 className={`text-[13px] font-semibold ${TONE_TEXT[tone(props.tone)]}`}>{title}</h4>}
          {description && <p className="text-[12px] text-muted-foreground">{description}</p>}
        </header>
      )}
      <InCardContext.Provider value>{children}</InCardContext.Provider>
    </section>
  );
}

export const Divider = (): React.JSX.Element => <hr className="border-0 border-t border-border" />;
