import React from 'react';
import { Icon } from '@astryxdesign/core/Icon';

import {
  DocumentGlyph,
  FileGlyph,
  ImageFileGlyph,
} from '../../../../components/icons/index.js';

export interface AttachmentCardProps {
  name: string;
  path?: string;
  isPastedText?: boolean;
  byteCount?: number | null;
  lineCount?: number | null;
  onClick?: () => void;
  className?: string;
}

export function formatByteCount(bytes?: number | null): string | null {
  if (bytes == null || Number.isNaN(bytes) || bytes <= 0) return null;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function attachmentKindDetails(name: string, isPastedText?: boolean) {
  if (isPastedText) {
    return { badge: 'TXT', Glyph: DocumentGlyph, label: 'Pasted text' };
  }
  const ext = name.includes('.') ? (name.split('.').pop()?.toUpperCase() ?? 'FILE') : 'FILE';
  const isImage = ['PNG', 'JPG', 'JPEG', 'GIF', 'WEBP', 'SVG'].includes(ext);
  const isCode = [
    'TS', 'TSX', 'JS', 'JSX', 'RS', 'GO', 'PY', 'SQL',
    'JSON', 'CSS', 'HTML', 'SH', 'YAML', 'YML', 'TOML', 'C', 'CPP',
  ].includes(ext);

  return {
    badge: ext,
    Glyph: isImage ? ImageFileGlyph : isCode ? FileGlyph : DocumentGlyph,
    label: isImage ? 'Image attachment' : 'File attachment',
  };
}

/** One attached prompt file, rendered by the final transcript item owner. */
export function AttachmentCard({
  name,
  isPastedText,
  byteCount,
  lineCount,
  onClick,
  className = '',
}: AttachmentCardProps): React.JSX.Element {
  const details = attachmentKindDetails(name, isPastedText);
  const Glyph = details.Glyph;
  const sizeLabel = formatByteCount(byteCount);
  const linesLabel = lineCount != null && lineCount > 0 ? `${lineCount} lines` : null;
  const metaParts = [details.label, sizeLabel, linesLabel].filter(Boolean);
  const CardElement = onClick ? 'button' : 'div';
  const buttonProps = onClick ? {
    type: 'button' as const,
    onClick,
    title: `Click to open ${name} in a tab`,
    'aria-label': `Open attachment ${name}`,
  } : {};
  const interaction = onClick
    ? 'group transition-colors interactive-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer select-none'
    : '';

  return (
    <CardElement
      {...buttonProps}
      className={`flex items-center gap-2.5 rounded-card border border-border bg-card px-3 py-2 text-left ${interaction} ${className}`}
    >
      <div className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-sm bg-muted text-foreground/70${onClick ? ' group-hover:text-foreground' : ''}`}>
        <Icon icon={Glyph} size="xsm" color="inherit" />
      </div>
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="type-caption truncate font-medium text-foreground max-w-[240px] sm:max-w-[340px]">
          {name}
        </span>
        <span className="type-micro truncate text-muted-foreground">{metaParts.join(' - ')}</span>
      </div>
      {onClick && (
        <div className="ml-2 flex shrink-0 items-center gap-1 rounded-compact-control bg-muted/60 px-2 py-0.5 type-micro text-muted-foreground transition-colors group-hover:bg-accent group-hover:text-foreground">
          <span>Open</span>
          <span aria-hidden="true" className="text-[11px] leading-none">↗</span>
        </div>
      )}
    </CardElement>
  );
}
