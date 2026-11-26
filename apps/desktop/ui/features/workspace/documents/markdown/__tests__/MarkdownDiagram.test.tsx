import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { MarkdownDiagram } from '../components/MarkdownDiagram.js';

// The diagram engine is a lazy chunk. Hold it behind a gate so the loading placeholder is observable
// deterministically instead of depending on how fast the import resolves on the machine.
const gate = vi.hoisted(() => Promise.withResolvers<void>());
vi.mock('../components/MarkdownDiagramImpl.js', async () => {
  await gate.promise;
  return { default: () => <figure data-testid="diagram-ready" /> };
});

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

test('a diagram shows a busy placeholder until its chunk loads, then the diagram', async () => {
  await act(async () => root.render(<MarkdownDiagram info="mermaid" source={'flowchart LR\n  A --> B'} />));
  expect(host.querySelector('figure[aria-busy="true"]')).not.toBeNull();
  expect(host.querySelector('[data-testid="diagram-ready"]')).toBeNull();
  await act(async () => { gate.resolve(); await gate.promise; });
  expect(host.querySelector('[data-testid="diagram-ready"]')).not.toBeNull();
  expect(host.querySelector('figure[aria-busy="true"]')).toBeNull();
});
