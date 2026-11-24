import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';

import type { TerminalAgentCatalog } from '../../../../platform/tauri/terminal/catalog.js';
import { useTerminalAgentCatalog } from '../useTerminalAgentCatalog.js';

const native = vi.hoisted(() => ({
  read: vi.fn<() => Promise<TerminalAgentCatalog>>(),
  listen: vi.fn<(listener: (revision: number) => void) => Promise<() => void>>(),
}));
vi.mock('../../../../platform/tauri/terminal/catalog.js', () => ({
  getTerminalAgentCatalog: native.read,
  onTerminalAgentsChanged: native.listen,
  refreshTerminalAgents: async () => {},
}));

test('native invalidations received during a catalog read trigger one trailing refresh', async () => {
  const first = Promise.withResolvers<TerminalAgentCatalog>();
  native.read.mockReturnValueOnce(first.promise).mockResolvedValue({ revision: 3, items: [] });
  let invalidate!: (revision: number) => void;
  native.listen.mockImplementation(async (listener) => {
    invalidate = listener;
    return () => {};
  });

  function Probe(): React.JSX.Element {
    return <output>{useTerminalAgentCatalog().revision}</output>;
  }

  const host = document.createElement('div');
  const root = createRoot(host);
  const reactEnvironment = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const previousActEnvironment = reactEnvironment.IS_REACT_ACT_ENVIRONMENT;
  reactEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
  try {
    await act(async () => root.render(<Probe />));
    await act(async () => {
      invalidate(2);
      invalidate(3);
      first.resolve({ revision: 1, items: [] });
    });
    expect(native.read).toHaveBeenCalledTimes(2);
    expect(host.textContent).toBe('3');
  } finally {
    await act(async () => root.unmount());
    reactEnvironment.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment;
  }
});
