import type { JSX } from 'react';
import { Icon } from '@astryxdesign/core/Icon';

import { FileGlyph } from '../../../../components/icons/index.js';

/** Small colored fallback badge used before the icon manifest is ready. */
export function WorkspaceFileBadge({ badge }: { badge?: string }): JSX.Element {
  const map: Record<string, { bg: string; fg: string; text: string }> = {
    ts: { bg: '#2f74c0', fg: '#fff', text: 'TS' },
    js: { bg: '#e8c020', fg: '#000', text: 'JS' },
    json: { bg: 'transparent', fg: '#c98a5a', text: '{}' },
    git: { bg: 'transparent', fg: '#f0662e', text: '' },
  };
  const value = badge ? map[badge] : undefined;
  if (!value) return <Icon icon={FileGlyph} size="xsm" color="secondary" />;
  if (value.text === '' || value.bg === 'transparent') {
    return <span className="text-[13px]" style={{ color: value.fg }}>{value.text || '⎇'}</span>;
  }
  return (
    <span
      className="flex h-4 w-4 items-center justify-center rounded-compact-control text-[8px] font-bold"
      style={{ background: value.bg, color: value.fg }}
    >
      {value.text}
    </span>
  );
}
