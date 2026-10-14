import { Loader2 } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { DocumentMessageCopy } from '../../model/messages.js';

export function DocumentMessage({ copy, glyph, busy = false, actionLabel, onAction }: {
  copy: DocumentMessageCopy;
  glyph: LucideIcon;
  busy?: boolean;
  actionLabel?: string;
  onAction?: () => void;
}): React.JSX.Element {
  const Glyph = busy ? Loader2 : glyph;
  const showAction = copy.action !== 'none' && actionLabel !== undefined && onAction !== undefined;
  return <div className="grid h-full place-items-center px-6"><div className="flex w-full max-w-[320px] flex-col items-center text-center" style={{ height: 232, justifyContent: 'flex-start', paddingTop: 40 }}>
    <Glyph size={28} strokeWidth={1.5} aria-hidden className={busy ? 'animate-spin text-muted-foreground' : 'text-muted-foreground'} />
    <div className="mt-4 flex flex-col items-center gap-1.5" role={busy ? 'status' : undefined} aria-live={busy ? 'polite' : undefined}>
      <p className="type-message font-medium text-foreground" style={{ textWrap: 'balance' }}>{copy.title}</p>
      {copy.body ? <p className="type-caption text-muted-foreground">{copy.body}</p> : null}
    </div>
    {showAction ? <button type="button" onClick={onAction} className="mt-5 rounded-compact-control border border-border px-3 py-1.5 type-caption text-foreground transition-colors interactive-surface focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">{actionLabel}</button> : null}
  </div></div>;
}

export const DOCUMENT_MESSAGE_HEIGHT = 232;
export type { LucideIcon };
