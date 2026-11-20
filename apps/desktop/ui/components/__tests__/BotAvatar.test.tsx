import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { BotAvatar } from '../BotAvatar.js';

test('keeps the original Baymax eye geometry and uses tokens only', () => {
  const html = renderToStaticMarkup(<BotAvatar preset="coral" />);
  expect(html).toContain('M9.9 11.3H14.1A2.5 2.5 0 1 1 14.1 12.7H9.9A2.5 2.5 0 1 1 9.9 11.3Z');
  expect(html).toContain('data-preset="coral"');
  expect(html).not.toMatch(/#[0-9a-f]{3,8}|rgb/i);
});

test('is decorative unless it is given a label', () => {
  expect(renderToStaticMarkup(<BotAvatar preset="teal" />)).toContain('aria-hidden="true"');
  const labelled = renderToStaticMarkup(<BotAvatar preset="teal" label="Research" />);
  expect(labelled).toContain('role="img"');
  expect(labelled).toContain('aria-label="Research"');
});

test('motion is opt-in and reuses independent eyes for the shared blink and wink sequence', () => {
  expect(renderToStaticMarkup(<BotAvatar preset="coral" />)).not.toContain('pill-loader-head');
  const moving = renderToStaticMarkup(<BotAvatar preset="coral" animated />);
  expect(moving).toContain('pill-loader-head');
  expect(moving).toContain('pill-loader-eyes');
  expect(moving).toContain('pill-loader-eye-left');
  expect(moving).toContain('pill-loader-eye-right');
  expect(moving).toContain('data-preset="coral"');
});
