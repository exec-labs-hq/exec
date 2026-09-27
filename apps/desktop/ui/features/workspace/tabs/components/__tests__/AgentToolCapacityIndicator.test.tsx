import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test } from 'vitest';

import { AgentToolCapacityIndicator } from '../AgentToolCapacityIndicator.js';

describe('AgentToolCapacityIndicator', () => {
  test('stays out of the tab strip until native capacity is available', () => {
    const html = renderToStaticMarkup(
      createElement(AgentToolCapacityIndicator, { browser: null, computer: null }),
    );

    expect(html).toBe('');
  });

  test('shows aggregate browser and Computer Use capacity without tab details', () => {
    const html = renderToStaticMarkup(
      createElement(AgentToolCapacityIndicator, {
        browser: { active: 3, limit: 24 },
        computer: { active: 1, limit: 1 },
      }),
    );

    expect(html).toContain('Browser 3/24');
    expect(html).toContain('Computer 1/1');
    expect(html).toContain('Computer: 1 of 1 Computer Use sessions in use - limit reached.');
    expect(html).toContain('text-destructive');
    expect(html).not.toContain('tabId');
    expect(html).not.toContain('https://');
  });
});
