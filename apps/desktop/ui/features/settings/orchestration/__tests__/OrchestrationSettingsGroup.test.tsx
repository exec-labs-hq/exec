import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { orchestrationGetSettings, orchestrationUpdateSettings, type OrchestrationSettings } from '../../../orchestration/public.js';
import { setOssModeForTests } from '../../../../platform/oss/oss-mode.js';
import { OrchestrationSettingsGroup } from '../OrchestrationSettingsGroup.js';

const settings = {
  delegationEnabled: true,
  rsiSwarmEnabled: false,
  openTabsInBackground: false,
};

vi.mock('../../../orchestration/public.js', () => ({
  orchestrationGetSettings: vi.fn(),
  orchestrationUpdateSettings: vi.fn(),
}));

const loadSettings = vi.mocked(orchestrationGetSettings);
const updateSettings = vi.mocked(orchestrationUpdateSettings);
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  loadSettings.mockReset().mockResolvedValue(settings);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  setOssModeForTests(null);
});

describe('OrchestrationSettingsGroup', () => {
  it('renders only the two user-editable preferences', async () => {
    await act(async () => root.render(<OrchestrationSettingsGroup />));
    const html = host.innerHTML;

    expect(html).toContain('Let a chat delegate work');
    expect(html).toContain('Let workers race in isolated worktrees (RSI Swarm)');
    expect(html).toContain('aria-label="Delegation enabled"');
    expect(html).toContain('aria-label="RSI Swarm enabled"');
    for (const gone of [
      'siblingMessaging',
      'Sibling',
      'adhocWorkersEnabled',
      'adhocWritersEnabled',
      'Delivery',
      'Open worker tabs in the background',
      'type="range"',
    ]) {
      expect(html).not.toContain(gone);
    }
  });

  it('recovers in place after the local API starts and displays its saved values', async () => {
    setOssModeForTests(true);
    loadSettings.mockRejectedValueOnce({ code: 'cloud_unavailable', message: 'raw details', retryable: true });
    const onRecovered = vi.fn();
    await act(async () => root.render(<OrchestrationSettingsGroup onRecovered={onRecovered} />));

    expect(host.textContent).toContain('Start the Exec API');
    expect(host.querySelector('[role="radiogroup"]')).toBeNull();
    expect(document.body.textContent).not.toContain('raw details');
    expect(onRecovered).not.toHaveBeenCalled();
    const dismiss = document.body.querySelector<HTMLButtonElement>('button[title="Dismiss notification"]');
    expect(dismiss).not.toBeNull();
    await act(async () => dismiss!.click());
    const retry = [...host.querySelectorAll('button')].find((button) => button.textContent === 'Try again');
    expect(retry).toBeDefined();
    await act(async () => retry!.click());

    expect(loadSettings).toHaveBeenCalledTimes(2);
    expect(onRecovered).toHaveBeenCalledOnce();
    expect(host.querySelector('[aria-label="Delegation enabled"] [aria-checked="true"]')?.textContent).toBe('On');
    expect(host.querySelector('[aria-label="RSI Swarm enabled"] [aria-checked="true"]')?.textContent).toBe('Off');
    expect(host.textContent).not.toContain('Start the Exec API');
  });

  it('offers a retry without self-hosted guidance for hosted accounts', async () => {
    setOssModeForTests(false);
    loadSettings.mockRejectedValueOnce({ code: 'cloud_unavailable', message: 'raw details', retryable: true });
    await act(async () => root.render(<OrchestrationSettingsGroup />));

    expect(host.textContent).toContain('Try again');
    expect(host.textContent).not.toContain('Start the Exec API');
    expect(host.querySelector('[role="radiogroup"]')).toBeNull();
  });

  it('serializes rapid toggles in strict order so an earlier settlement never clobbers a newer choice', async () => {
    const first = Promise.withResolvers<OrchestrationSettings>();
    const second = Promise.withResolvers<OrchestrationSettings>();
    updateSettings.mockImplementationOnce(() => first.promise).mockImplementationOnce(() => second.promise);
    await act(async () => root.render(<OrchestrationSettingsGroup />));

    const delegationOff = host.querySelector<HTMLButtonElement>('[aria-label="Delegation enabled"] button:last-child')!;
    const swarmOn = host.querySelector<HTMLButtonElement>('[aria-label="RSI Swarm enabled"] button:first-child')!;
    await act(async () => {
      delegationOff.click();
      swarmOn.click();
    });

    expect(updateSettings).toHaveBeenCalledTimes(1);
    expect(updateSettings).toHaveBeenNthCalledWith(1, { delegationEnabled: false, rsiSwarmEnabled: false, openTabsInBackground: false });
    expect(host.querySelector('[aria-label="Delegation enabled"] [aria-checked="true"]')?.textContent).toBe('Off');
    expect(host.querySelector('[aria-label="RSI Swarm enabled"] [aria-checked="true"]')?.textContent).toBe('On');

    await act(async () => {
      first.resolve({ delegationEnabled: false, rsiSwarmEnabled: false, openTabsInBackground: false });
      await Promise.resolve();
    });
    expect(updateSettings).toHaveBeenCalledTimes(2);
    expect(updateSettings).toHaveBeenNthCalledWith(2, { delegationEnabled: false, rsiSwarmEnabled: true, openTabsInBackground: false });
    expect(host.querySelector('[aria-label="RSI Swarm enabled"] [aria-checked="true"]')?.textContent).toBe('On');

    await act(async () => {
      second.resolve({ delegationEnabled: false, rsiSwarmEnabled: true, openTabsInBackground: false });
      await Promise.resolve();
    });
    expect(host.querySelector('[aria-label="Delegation enabled"] [aria-checked="true"]')?.textContent).toBe('Off');
    expect(host.querySelector('[aria-label="RSI Swarm enabled"] [aria-checked="true"]')?.textContent).toBe('On');
  });
});
