import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { SidebarStatusIcon } from '../SidebarStatusIcon.js';
import type { WorktreeStatusState } from '../model/worktree-icon.js';

const STATES: WorktreeStatusState[] = ['needs_you', 'working', 'failed', 'paused', 'idle'];

describe('SidebarStatusIcon', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  const glyph = async (state: WorktreeStatusState): Promise<string> => {
    await act(async () =>
      root.render(<SidebarStatusIcon status={{ state, label: state, detail: '' }} focusable={false} />),
    );
    return host.querySelector('svg')?.getAttribute('class') ?? '';
  };

  it('draws a failure in the same quiet tone as the idle and paused icons, not in red', async () => {
    const failed = await glyph('failed');
    expect(failed).toContain('text-icon-muted');
    expect(failed).not.toContain('text-destructive');
  });

  it('keeps warning amber for a session that needs the person', async () => {
    expect(await glyph('needs_you')).toContain('text-warning');
  });

  it('never uses the destructive color for any state', async () => {
    for (const state of STATES) expect(await glyph(state)).not.toContain('text-destructive');
  });
});
