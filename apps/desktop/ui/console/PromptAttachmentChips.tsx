/**
 * Attached-file chips for the prompt composers.
 *
 * One implementation is shared by the workspace composer and the plan composer
 * so the row never drifts between the two places a person attaches a file.
 *
 * The chip is deliberately small and monochrome: an attachment is a fact about
 * the message being written, not a file browser row. It carries a quiet glyph
 * for the kind of file, the name middle-truncated so the tail that
 * distinguishes `Screenshot ... 4.10.40 PM.png` survives, and a remove control
 * that only lights up under the pointer.
 *
 * Astryx's `Icon` spreads caller props after its own, so passing `className` to
 * it replaces the class that carries width and height and the glyph renders at
 * its intrinsic size. Sizing goes on a wrapper element instead.
 */

import { Icon } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import { DocumentGlyph, ImageFileGlyph, XGlyph } from '../shared/icons.js';
import { splitAttachmentName, type PromptAttachment } from './prompt-attachments.js';

const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'heic', 'tiff', 'avif']);


function isImage(name: string): boolean {
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return false;
  return IMAGE_EXTENSIONS.has(name.slice(dot + 1).toLowerCase());
}


interface PromptAttachmentChipsProps {
  attachments: readonly PromptAttachment[];
  onRemove: (id: string) => void;
  /** Horizontal padding class so each composer can align the row to its own gutter. */
  className?: string;
}

export function PromptAttachmentChips({
  attachments,
  onRemove,
  className = '',
}: PromptAttachmentChipsProps): React.JSX.Element | null {
  if (attachments.length === 0) return null;

  return (
    <div
      className={'flex flex-wrap items-center gap-1 pb-1.5 pt-1.5 ' + className}
      role="list"
      aria-label="Attached files"
    >
      {attachments.map((attachment) => {
        const { head, tail } = splitAttachmentName(attachment.name);
        return (
          <span
            key={attachment.id}
            role="listitem"
            title={attachment.kind === 'pasted-text' ? attachment.name : attachment.path}
            className="group inline-flex h-[22px] max-w-[13rem] items-center gap-1.5 rounded-pill border border-border/60 bg-muted/40 pl-1.5 pr-1 text-[11.5px] leading-none text-muted-foreground transition-colors duration-(--duration-fast) hover:border-border-strong hover:bg-muted hover:text-foreground"
          >
            <span aria-hidden="true" className="grid h-3 w-3 shrink-0 place-items-center text-icon-secondary">
              <Icon icon={isImage(attachment.name) ? ImageFileGlyph : DocumentGlyph} size="xsm" color="inherit" />
            </span>
            <span className="flex min-w-0 items-baseline">
              <span className="min-w-0 truncate">{head}</span>
              {tail && <span className="shrink-0">{tail}</span>}
            </span>
            <Tooltip content="Remove attachment" hasHoverIndication={false}>
              <button
                type="button"
                aria-label={`Remove ${attachment.name}`}
                onClick={() => onRemove(attachment.id)}
                className="grid h-4 w-4 shrink-0 place-items-center rounded-pill text-muted-foreground/40 transition-[color,background-color] duration-(--duration-fast) group-hover:text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
              >
                <span className="grid scale-90 place-items-center">
                  <Icon icon={XGlyph} size="xsm" color="inherit" />
                </span>
              </button>
            </Tooltip>
          </span>
        );
      })}
    </div>
  );
}
