import type { JSX, ReactNode } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { CheckGlyph, CopyGlyph } from '../../../../components/icons/index.js';
import { useCopyFeedback } from '../runtime/useCopyFeedback.js';

/** A person's message with a copy button that shows only on hover or keyboard focus, as in ChatGPT and Claude. */
export function UserMessageCopy({ text, children }: { text: string; children: ReactNode }): JSX.Element {
  const { copied, copy } = useCopyFeedback(text);
  return (
    <div className="group/user flex w-full min-w-0 flex-col items-end gap-1">
      {children}
      {text && (
        <button
          type="button"
          aria-label={copied ? 'Copied' : 'Copy message'}
          title={copied ? 'Copied' : 'Copy message'}
          onClick={() => { void copy(); }}
          className="flex h-6 w-6 items-center justify-center rounded-sm text-muted-foreground opacity-0 transition-opacity duration-(--duration-fast) interactive-surface hover:text-foreground focus-visible:text-foreground focus-visible:opacity-100 group-hover/user:opacity-100 outline-none"
        >
          <Icon icon={copied ? CheckGlyph : CopyGlyph} size="xsm" color="inherit" />
        </button>
      )}
    </div>
  );
}
