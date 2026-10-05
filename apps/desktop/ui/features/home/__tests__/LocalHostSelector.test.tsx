import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';

import { LocalHostSelector } from '../components/LocalHostSelector.js';

test('LocalHostSelector renders trigger with laptop icon and computer status', () => {
  const markup = renderToStaticMarkup(<LocalHostSelector />);
  expect(markup).toContain('aria-haspopup="dialog"');
  expect(markup).toContain('aria-label="Local computer: Abduls-MacBook-Pro.local"');
  expect(markup).toContain('bg-emerald-500');
  expect(markup).toContain('lucide-laptop-minimal');
});

test('LocalHostSelector renders popover with host name and disabled connect action when open', () => {
  const markup = renderToStaticMarkup(<LocalHostSelector defaultOpen />);
  expect(markup).toContain('role="dialog"');
  expect(markup).toContain('Local');
  expect(markup).toContain('This Mac');
  expect(markup).toContain('Abduls-MacBook-Pro.local');
  expect(markup).toContain('Connect new host');
  expect(markup).toContain('disabled=""');
});

test('LocalHostSelector renders coming soon tooltip for connect new host', () => {
  const markup = renderToStaticMarkup(<LocalHostSelector defaultOpen connectTooltipOpen />);
  expect(markup).toContain('title="Coming soon"');
});

