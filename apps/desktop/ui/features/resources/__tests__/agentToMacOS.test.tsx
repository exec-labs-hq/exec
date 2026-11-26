import { execFileSync } from 'node:child_process';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { countWorkingAgents } from '../model/format.js';
import { KEEP_AWAKE_STORAGE_KEY } from '../model/keep-awake.js';

// Stand-in for the Rust `set_keep_awake`: the same `/usr/bin/caffeinate -i -s -w <pid>` child.
const bridge = vi.hoisted(() => ({ hold: null as null | { pid: number | undefined; kill: () => void } }));
vi.mock('../../../platform/tauri/app.js', () => ({
  keepAwakeSupported: () => Promise.resolve(true),
  getProcessResources: () => Promise.resolve(null),
  setKeepAwake: async (active: boolean) => {
    const { spawn: start } = await import('node:child_process');
    if (active && !bridge.hold) {
      const child = start('/usr/bin/caffeinate', ['-i', '-s', '-w', String(process.pid)], { stdio: 'ignore' });
      bridge.hold = { pid: child.pid, kill: () => child.kill() };
    } else if (!active && bridge.hold) {
      bridge.hold.kill();
      bridge.hold = null;
    }
    return bridge.hold !== null;
  },
}));

import { useKeepAwake } from '../runtime/useKeepAwake.js';

/** The hook is what holds the Mac; the shell mounts it for the window's whole life. */
function Holder({ workingAgents }: { workingAgents: number }): null {
  useKeepAwake(workingAgents);
  return null;
}

const osHolds = (pid: number | undefined): boolean =>
  execFileSync('/usr/bin/pmset', ['-g', 'assertions'], { encoding: 'utf8' })
    .split('\n').some((line) => line.includes(`pid ${pid}(caffeinate)`) && line.includes('PreventUserIdleSystemSleep'));

describe.skipIf(process.platform !== 'darwin')('agent working to macOS holding the Mac awake', () => {
  let root: Root;
  let host: HTMLDivElement;
  const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 600)); });
  const render = (states: Record<string, string>) =>
    act(async () => root.render(<Holder workingAgents={countWorkingAgents(states)} />));

  beforeEach(() => {
    Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
    window.localStorage.clear();
    bridge.hold = null;
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    bridge.hold?.kill();
    host.remove();
  });

  test('Agent mode: working agent makes macOS hold the Mac, finishing releases it', async () => {
    window.localStorage.setItem(KEEP_AWAKE_STORAGE_KEY, 'auto');
    await render({ chat1: 'idle' });
    expect(bridge.hold).toBeNull();
    await render({ chat1: 'working' });
    const pid = bridge.hold?.pid;
    await settle();
    expect(osHolds(pid)).toBe(true);
    await render({ chat1: 'ready' });
    await settle();
    expect(osHolds(pid)).toBe(false);
  });

  test('On mode: macOS holds the Mac with no agent at all, until switched Off', async () => {
    window.localStorage.setItem(KEEP_AWAKE_STORAGE_KEY, 'on');
    await render({});
    const pid = bridge.hold?.pid;
    await settle();
    expect(osHolds(pid)).toBe(true);
    window.localStorage.setItem(KEEP_AWAKE_STORAGE_KEY, 'off');
  });
});
