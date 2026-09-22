import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { WorkerTabParentLink } from '../WorkerTabParentLink.js';

describe('WorkerTabParentLink', () => {
  it('renders parent link button with aria-label and icon', () => {
    const onOpen = vi.fn();
    const html = renderToStaticMarkup(
      createElement(WorkerTabParentLink, { parentTitle: 'Investigate bug', onOpenParent: onOpen }),
    );

    expect(html).toContain('aria-label="Open parent Investigate bug"');
    expect(html).toContain('Open parent');
    expect(html).toContain('h-6 w-6');
    expect(html).toContain('group-hover/tab:opacity-100');
    expect(html).toContain('opacity-0');
  });

  it('renders with opacity-100 when active is true', () => {
    const onOpen = vi.fn();
    const html = renderToStaticMarkup(
      createElement(WorkerTabParentLink, { parentTitle: 'Investigate bug', active: true, onOpenParent: onOpen }),
    );

    expect(html).toContain('opacity-100');
  });
});
