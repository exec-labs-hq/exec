import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { TerminalAgentCatalogItem } from '../../../../platform/tauri/terminal/catalog.js';
import { CuratedTerminalAgentDetail } from '../components/CuratedTerminalAgentDetail.js';

const mocks = vi.hoisted(() => ({
  installHarness: vi.fn(), getTerminalAgentCatalog: vi.fn(), revalidateTerminalAgents: vi.fn(),
  setTerminalAgentEnabled: vi.fn(), setTerminalAgentExecutable: vi.fn(), openExternalUrl: vi.fn(),
  onChanged: vi.fn(),
}));
vi.mock('../../../../platform/tauri/harness/configuration.js', () => ({
  HARNESS_INSTALL_UNAVAILABLE: 'harness_install_unavailable', installHarness: mocks.installHarness,
}));
vi.mock('../../../../platform/tauri/terminal/catalog.js', () => ({
  getTerminalAgentCatalog: mocks.getTerminalAgentCatalog,
  setTerminalAgentEnabled: mocks.setTerminalAgentEnabled,
  setTerminalAgentExecutable: mocks.setTerminalAgentExecutable,
}));
vi.mock('../../../../platform/tauri/window.js', () => ({ openExternalUrl: mocks.openExternalUrl }));
vi.mock('../../../agents/public.js', () => ({ agentStatusCopy: () => ({ sentence: '', label: '' }) }));
vi.mock('../../../terminal/public.js', () => ({ revalidateTerminalAgents: mocks.revalidateTerminalAgents }));

function agent(id = 'prime_agent', found = false): TerminalAgentCatalogItem {
  return {
    id: `terminal:curated:${id}`, experience: 'terminal', source: 'curated', displayName: id,
    description: '', icon: id, order: 1, enabled: false, readiness: found ? 'ready' : 'not_installed',
    reason: found ? null : 'not_found', version: null, installationUrl: 'https://vendor.example/install',
    acceptsLaunchPrompt: false, canWriteLessons: false,
    terminal: { startsAs: id, found, location: null, program: null, launchArgs: [], probeArgs: [], editable: false },
  };
}
let host: HTMLDivElement;
let root: Root;
const click = (label: string) => act(async () => {
  const button = [...host.querySelectorAll('button')].find(item => item.textContent === label);
  expect(button, `button ${label}`).toBeDefined();
  button?.click();
});
const render = (item = agent()) => act(async () => {
  root.render(<CuratedTerminalAgentDetail agent={item} onChanged={mocks.onChanged} />);
});
beforeEach(async () => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  vi.resetAllMocks();
  mocks.installHarness.mockResolvedValue(undefined);
  mocks.getTerminalAgentCatalog.mockResolvedValue({ revision: 1, items: [agent()] });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await render();
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

test.each(['prime_agent', 'droid', 'mistral_vibe'])('Install launches %s without enabling it', async id => {
  await render(agent(id));
  await click('Install');
  expect(mocks.installHarness).toHaveBeenCalledExactlyOnceWith(`terminal:curated:${id}`);
  expect(mocks.setTerminalAgentEnabled).not.toHaveBeenCalled();
  expect(host.textContent).toContain('Follow installation in Terminal');
});

test('returning to Exec refreshes the terminal catalog and stops checking after discovery', async () => {
  await click('Install');
  mocks.getTerminalAgentCatalog.mockResolvedValue({ revision: 2, items: [agent('prime_agent', true)] });
  await act(async () => window.dispatchEvent(new Event('focus')));
  expect(mocks.getTerminalAgentCatalog).toHaveBeenCalledTimes(1);
  expect(mocks.revalidateTerminalAgents).toHaveBeenCalled();
  expect(mocks.onChanged).toHaveBeenCalled();
  expect(host.textContent).not.toContain('Follow installation in Terminal');
  expect(mocks.setTerminalAgentEnabled).not.toHaveBeenCalled();
});

test('Check again refreshes and Stop checking leaves Terminal installation alone', async () => {
  await click('Install');
  await click('Check again');
  expect(mocks.getTerminalAgentCatalog).toHaveBeenCalledTimes(1);
  expect(host.textContent).toContain('Follow installation in Terminal');
  await click('Stop checking');
  await act(async () => window.dispatchEvent(new Event('focus')));
  expect(mocks.getTerminalAgentCatalog).toHaveBeenCalledTimes(1);
  expect(host.textContent).not.toContain('Follow installation in Terminal');
});

test('unsupported installation opens the official guide, and browser failure is visible', async () => {
  mocks.installHarness.mockRejectedValue({ code: 'harness_install_unavailable' });
  mocks.openExternalUrl.mockRejectedValue(new Error('browser unavailable'));
  await click('Install');
  expect(mocks.openExternalUrl).toHaveBeenCalledExactlyOnceWith('https://vendor.example/install');
  expect(document.body.textContent).toContain('Could not open the installation guide. Try again.');
});

test('a failed terminal launch offers a retry without a waiting card', async () => {
  mocks.installHarness.mockRejectedValue({ code: 'harness_install_launch_failed' });
  await click('Install');
  expect(document.body.textContent).toContain('Could not start the install. Try again.');
  expect(host.textContent).not.toContain('Follow installation in Terminal');
});
