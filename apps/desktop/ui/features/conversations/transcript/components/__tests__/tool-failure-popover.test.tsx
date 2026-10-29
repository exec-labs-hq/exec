import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import type { HarnessContentBlock } from '../../../../../entities/harness/model/content.js';
import { ToolCallRow } from '../ToolCallRow.js';

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
const block = (overrides: Partial<HarnessContentBlock> = {}): HarnessContentBlock => ({
  id: 'output', blockKey: 'output', ordinal: 0, contentModelVersion: 1,
  semanticType: 'tool.output', relation: 'result', label: null, mediaType: 'text/plain',
  revision: 1, storage: { kind: 'inline_text', text: 'First file\n# Request\n\nPlan\ncat: contract.md: No such file or directory' },
  metadata: null, complete: true, contentSha256: null, byteCount: 120, ...overrides,
});

async function inspect(blocks: readonly HarnessContentBlock[], check: (host: HTMLDivElement, onOpen: ReturnType<typeof vi.fn>) => Promise<void>): Promise<void> {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const onOpen = vi.fn();
  try {
    await act(async () => root.render(<ToolCallRow label="Ran cat" status="failed" chip={null} blocks={blocks} onOpenOutput={onOpen} />));
    await check(host, onOpen);
  } finally { await act(async () => root.unmount()); host.remove(); }
}
async function open(host: HTMLElement): Promise<void> {
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label^="View error details"]')?.click());
}

test('the error control opens actual output beyond the preview without toggling its sibling disclosure', async () => {
  await inspect([block()], async (host) => {
    const disclosure = host.querySelector('button[aria-expanded]');
    expect(host.querySelector('button button')).toBeNull();
    expect(host.textContent).not.toContain('Could not finish');
    await open(host);
    const dialog = document.querySelector('[role="dialog"][aria-label="Tool error"]');
    expect(dialog?.textContent).toContain('Recorded output');
    expect(dialog?.textContent).toContain('cat: contract.md: No such file or directory');
    expect(disclosure?.getAttribute('aria-expanded')).toBe('false');
    const original = block().storage;
    expect(dialog?.querySelector('pre')?.textContent).toBe(original.kind === 'inline_text' ? original.text : '');
    expect(dialog?.querySelector('[aria-label="Error content"]')?.getAttribute('tabindex')).toBe('0');
    await act(async () => dialog?.querySelector<HTMLButtonElement>('[aria-label="Close error details"]')?.click());
    expect(host.querySelector('[aria-label^="View error details"]')?.getAttribute('aria-expanded')).toBe('false');
  });
});

test('missing recorded messages have honest explanatory copy', async () => {
  await inspect([], async (host) => {
    await open(host);
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('No error details were recorded.');
  });
});

test('artifact errors open through the existing full-output action', async () => {
  const error = block({ semanticType: 'process.stderr', relation: 'error', storage: { kind: 'artifact', artifactId: 'error-artifact' } });
  await inspect([error], async (host, onOpen) => {
    await open(host);
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain('These details are saved in the full output.');
    const action = [...(dialog?.querySelectorAll('button') ?? [])].find((button) => button.textContent === 'View full output');
    await act(async () => action?.click());
    expect(onOpen).toHaveBeenCalledWith(error, 'Error details');
  });
});

test('recorded HTML error text renders as text', async () => {
  await inspect([block({ storage: { kind: 'inline_json', value: { error: '<img src=x onerror=alert(1)>' } } })], async (host) => {
    await open(host);
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.querySelector('pre')?.textContent).toBe('<img src=x onerror=alert(1)>');
    expect(dialog?.querySelector('img')).toBeNull();
  });
});
