import { ArrowDown, ArrowRight } from 'lucide-react';

import { isList } from '../model/values.js';
import { InlineText } from './InlineText.js';
import { TONE_TEXT, tone, type Props } from './props.js';
import { MAX_EXPLAIN_ITEMS, readItemFields } from './Steps.js';

/** Boxes joined by arrows, for a sequence or a pipeline. Wraps rather than scrolls. */
export function Flow({ props }: { props: Props }): React.JSX.Element {
  const items = (isList(props.items) ? props.items : []).slice(0, MAX_EXPLAIN_ITEMS);
  const column = props.direction === 'column';
  const Arrow = column ? ArrowDown : ArrowRight;
  return (
    <ol className={`flex min-w-0 gap-1.5 ${column ? 'w-fit max-w-full flex-col items-stretch' : 'flex-wrap items-stretch'}`}>
      {items.map((item, index) => {
        const [label = '', detail = '', itemTone = ''] = readItemFields(item, ['label', 'detail', 'tone']);
        return (
          <li key={index} className={`flex items-center gap-1.5 ${column ? 'flex-col items-stretch' : ''}`}>
            <div className="flex min-w-0 max-w-56 flex-col gap-0.5 rounded-card border border-border bg-card px-2.5 py-1.5">
              <span className={`text-[12.5px] font-medium [overflow-wrap:anywhere] ${TONE_TEXT[tone(itemTone)]}`}><InlineText value={label} /></span>
              {detail && <span className="text-[11.5px] text-muted-foreground [overflow-wrap:anywhere]"><InlineText value={detail} /></span>}
            </div>
            {index < items.length - 1 && <Arrow aria-hidden="true" className="size-3.5 shrink-0 self-center text-muted-foreground" />}
          </li>
        );
      })}
    </ol>
  );
}
