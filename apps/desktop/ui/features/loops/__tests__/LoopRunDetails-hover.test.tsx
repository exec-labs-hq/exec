import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { LoopRunDetails } from '../components/LoopRunDetails.js';

test('run details retain disclosure and keyboard focus without a hover wash', () => {
  const host = document.createElement('div');
  host.innerHTML = renderToStaticMarkup(<LoopRunDetails detail="Completed three steps." />);
  const summary = host.querySelector('summary')!;
  expect(summary.textContent).toBe('Show details');
  expect(summary.classList.contains('interactive-surface')).toBe(false);
  expect(summary.classList.contains('focus-visible:ring-2')).toBe(true);
  expect(host.querySelector('pre')?.textContent).toBe('Completed three steps.');
  expect(host.querySelector('button')).not.toBeNull();
});
