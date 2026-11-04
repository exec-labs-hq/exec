import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { TaskResourcePanel } from '../components/TaskResourcePanel.js';
import type { PanelResourceResolverPort } from '../model/resource-panel-ports.js';
import { useTaskResourcePanel } from '../runtime/useTaskResourcePanel.js';

const id = 'browser:00000000-0000-4000-8000-000000000001';

test('recreating a lost Browser page requires the explicit saved-address action', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const resolve = vi.fn<PanelResourceResolverPort['resolve']>(async () => ({ status: 'unavailable', reason: 'browser_closed', canReopen: true }));
  function Probe() {
    const controller = useTaskResourcePanel({ accountId: 'account', conversationId: 'chat', storage: null, resolver: { resolve } });
    return <>
      <button onClick={() => controller.openResource({ conversationId: 'chat', workerId: null, generation: null, reportRevision: null,
        resource: { resourceId: id, kind: 'browser', title: 'Example', state: 'saved', version: '1' } })}>Open page</button>
      {controller.state.open && <TaskResourcePanel controller={controller} mode="docked" renderViewer={() => <span>page</span>} />}
    </>;
  }
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const click = async (label: string) => {
    const button = [...host.querySelectorAll('button')].find((node) => node.textContent === label);
    if (!button) throw new Error(`Missing ${label}`);
    await act(async () => button.click());
  };
  try {
    await act(async () => root.render(<Probe />));
    expect(resolve).not.toHaveBeenCalled();
    await click('Open page');
    expect(resolve).toHaveBeenCalledOnce();
    expect(resolve.mock.calls[0]?.[0].reopen).not.toBe(true);
    expect(host.textContent).toContain('The original page is closed');
    await click('Open saved address');
    expect(resolve).toHaveBeenCalledTimes(2);
    expect(resolve.mock.calls[1]?.[0].reopen).toBe(true);
    // Native supplies any replacement page. No URL or runtime label is supplied by the panel.
    expect(resolve.mock.calls[1]?.[0]).not.toHaveProperty('url');
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
