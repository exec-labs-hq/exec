import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, test, vi } from 'vitest';
import { onToastDispatchedForTest } from '../../../../../components/toast.js';
import type { HarnessContentBlock } from '../../../../../entities/harness/model/content.js';
import { ToolCallRow } from '../ToolCallRow.js';
import { ToolDisclosureScope } from '../ToolDisclosureScope.js';

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
afterEach(() => vi.unstubAllEnvs());
const output: HarnessContentBlock = {
  id: 'output', blockKey: 'output', ordinal: 0, contentModelVersion: 1,
  semanticType: 'tool.output', relation: 'result', label: null, mediaType: 'text/plain',
  revision: 1, storage: { kind: 'inline_text', text: 'Saved output' }, metadata: null,
  complete: true, contentSha256: null, byteCount: 12,
};
const row = (key = 'one') => <ToolCallRow key={key} label={`Ran ${key}`} chip={null} status="completed" blocks={[output]} />;
async function mounted(check: (host: HTMLDivElement, show: (node: ReactNode) => Promise<void>) => Promise<void>): Promise<void> {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try { await check(host, async (node) => { await act(async () => root.render(node)); }); }
  finally { await act(async () => root.unmount()); host.remove(); }
}
async function click(button: HTMLButtonElement | null): Promise<void> {
  if (!button) throw new Error('Missing disclosure control');
  await act(async () => button.click());
}

test('expand-all opens nested payloads and newly arriving tool rows', async () => {
  await mounted(async (host, show) => {
    await show(<ToolDisclosureScope hasToolDetails>{row()}</ToolDisclosureScope>);
    expect(host.querySelectorAll('[aria-expanded="false"]')).toHaveLength(2);
    await click(host.querySelector('[aria-label="Expand all tool calls"]'));
    expect(host.querySelectorAll('[aria-expanded="true"]')).toHaveLength(2);
    expect(host.querySelectorAll('[inert]')).toHaveLength(0);
    await show(<ToolDisclosureScope hasToolDetails>{row()}{row('two')}</ToolDisclosureScope>);
    expect(host.querySelectorAll('[aria-expanded="true"]')).toHaveLength(4);
  });
});

test('individual arrows remain usable, and collapse-all closes every disclosure', async () => {
  await mounted(async (host, show) => {
    await show(<ToolDisclosureScope hasToolDetails>{row()}{row('two')}</ToolDisclosureScope>);
    await click(host.querySelector('[aria-label="Expand all tool calls"]'));
    await click(host.querySelector('button[aria-expanded]'));
    expect(host.querySelectorAll('[aria-expanded="true"]')).toHaveLength(3);
    await click(host.querySelector('[aria-label="Collapse all tool calls"]'));
    expect(host.querySelectorAll('[aria-expanded="false"]')).toHaveLength(4);
    await click(host.querySelector('[aria-label="Expand all tool calls"]'));
    expect(host.querySelectorAll('[aria-expanded="true"]')).toHaveLength(4);
    const payload = host.querySelectorAll<HTMLButtonElement>('button[aria-expanded]')[1];
    await click(payload ?? null);
    expect(payload?.getAttribute('aria-expanded')).toBe('false');
  });
});

test('bulk actions affect only their own agent response', async () => {
  await mounted(async (host, show) => {
    await show(<><ToolDisclosureScope hasToolDetails>{row()}</ToolDisclosureScope><ToolDisclosureScope hasToolDetails>{row('two')}</ToolDisclosureScope></>);
    await click(host.querySelector('[aria-label="Expand all tool calls"]'));
    const responses = host.querySelectorAll('[aria-label="Agent response"]');
    expect(responses[0]?.querySelectorAll('[aria-expanded="true"]')).toHaveLength(2);
    expect(responses[1]?.querySelectorAll('[aria-expanded="false"]')).toHaveLength(2);
  });
});

test('release builds expose an icon-only bulk action', async () => {
  vi.stubEnv('DEV', false);
  await mounted(async (host, show) => {
    await show(<ToolDisclosureScope hasToolDetails>{row()}</ToolDisclosureScope>);
    const button = host.querySelector('[aria-label="Expand all tool calls"]');
    expect(button).not.toBeNull();
    expect(button?.textContent).toBe('');
    expect(button?.querySelector('svg')).not.toBeNull();
    expect(host.textContent).not.toContain('Development');
    await click(button as HTMLButtonElement | null);
    expect(host.querySelectorAll('[aria-expanded="true"]')).toHaveLength(2);
  });
});

test('responses without tool details have no bulk action', async () => {
  await mounted(async (host, show) => {
    await show(<ToolDisclosureScope hasToolDetails={false}><p>Saved assistant response</p></ToolDisclosureScope>);
    expect(host.querySelector('button')).toBeNull();
  });
});

test('switching response identity resets its bulk action', async () => {
  await mounted(async (host, show) => {
    await show(<ToolDisclosureScope key="first" hasToolDetails>{row()}</ToolDisclosureScope>);
    await click(host.querySelector('[aria-label="Expand all tool calls"]'));
    await show(<ToolDisclosureScope key="second" hasToolDetails>{row()}</ToolDisclosureScope>);
    expect(host.querySelectorAll('[aria-expanded="false"]')).toHaveLength(2);
  });
});

test('places Copy all response to the left of Expand all tool calls and triggers copy feedback', async () => {
  const onCopy = vi.fn();
  await mounted(async (host, show) => {
    await show(
      <ToolDisclosureScope hasToolDetails onCopyAllResponse={onCopy}>
        {row()}
      </ToolDisclosureScope>,
    );
    const buttons = Array.from(host.querySelectorAll('button[aria-label]'));
    const copyBtn = host.querySelector('button[aria-label="Copy all response"]');
    const expandBtn = host.querySelector('button[aria-label="Expand all tool calls"]');
    expect(copyBtn).toBeTruthy();
    expect(expandBtn).toBeTruthy();
    expect(buttons.indexOf(copyBtn as HTMLButtonElement)).toBeLessThan(
      buttons.indexOf(expandBtn as HTMLButtonElement),
    );

    await click(copyBtn as HTMLButtonElement);
    expect(onCopy).toHaveBeenCalledTimes(1);
    expect(host.querySelector('button[aria-label="Copied"]')).toBeTruthy();
  });
});

test('renders Copy all response even when there are no tool details', async () => {
  const onCopy = vi.fn();
  await mounted(async (host, show) => {
    await show(
      <ToolDisclosureScope hasToolDetails={false} onCopyAllResponse={onCopy}>
        <p>Assistant text message only</p>
      </ToolDisclosureScope>,
    );
    expect(host.querySelector('button[aria-label="Copy all response"]')).toBeTruthy();
    expect(host.querySelector('button[aria-label="Expand all tool calls"]')).toBeNull();
  });
});

test('does not fake Copied checkmark and shows error toast when copy fails', async () => {
  const onCopy = vi.fn().mockRejectedValueOnce(new Error('denied'));
  const toasts: string[] = [];
  const off = onToastDispatchedForTest((event) => toasts.push(event.uniqueID));
  await mounted(async (host, show) => {
    await show(
      <ToolDisclosureScope hasToolDetails={false} onCopyAllResponse={onCopy}>
        <p>Assistant text message only</p>
      </ToolDisclosureScope>,
    );
    await click(host.querySelector('button[aria-label="Copy all response"]'));
    expect(host.querySelector('button[aria-label="Copied"]')).toBeNull();
    expect(toasts).toEqual(['clipboard:copy']);
  });
  off();
});

