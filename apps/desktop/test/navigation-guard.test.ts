/**
 * The gate that stands between a navigation and an unsaved surface.
 *
 * The invariant is one sentence: a route change never unmounts unsaved work
 * without either a settled save or a decision the person actually made.
 *
 * The interesting cases are the ones where the answer is not a clean yes or no.
 * A guard that throws, or that never settles, has not saved anything - and the
 * earlier version of this module treated both as consent, which is how a bug in
 * a surface became a way to lose someone's typing. It now fails closed, and
 * because failing closed with no escape would trap the person in the window, it
 * asks them instead.
 *
 * The refusal is tagged, not boolean, because the offers differ. Unsaved text
 * can be discarded by someone who decides to. A turn that could not be proven
 * stopped cannot be, and offering an ordinary discard for it would walk away
 * from a live agent.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Window } from 'happy-dom';
import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react';

const browser = new Window();
Object.assign(globalThis, {
  window: browser,
  document: browser.document,
  IS_REACT_ACT_ENVIRONMENT: true,
});

const {
  NavigationGuardProvider,
  useConfirmLeave,
  useLeaveGuard,
  GUARD_TIMEOUT_MS,
} = await import('../ui/app/console/navigation/public.js');
type LeaveDecision = import('../ui/app/console/navigation/public.js').LeaveDecision;

interface Mounted {
  confirmLeave: () => Promise<boolean>;
  /** Click a button in the prompt by its visible label. */
  click: (label: string) => Promise<void>;
  prompt: () => string | null;
}

/** Mount a provider holding one guard, and expose the shell's side of it. */
async function mount(
  t: { after: (fn: () => Promise<void> | void) => void },
  guard: () => Promise<LeaveDecision>,
): Promise<Mounted> {
  const host = browser.document.createElement('div');
  browser.document.body.appendChild(host);
  const root = createRoot(host as unknown as HTMLElement);
  const shell: { confirmLeave: (() => Promise<boolean>) | null } = { confirmLeave: null };

  function Surface(): null {
    useLeaveGuard(guard);
    return null;
  }
  function Shell(): React.ReactNode {
    shell.confirmLeave = useConfirmLeave();
    return createElement(Surface);
  }

  await act(async () => {
    root.render(createElement(NavigationGuardProvider, null, createElement(Shell)));
  });
  t.after(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  return {
    confirmLeave: () => {
      assert.ok(shell.confirmLeave, 'the shell must be able to ask');
      return shell.confirmLeave();
    },
    click: async (label) => {
      const button = [...host.querySelectorAll('button')].find(
        (element) => element.textContent?.trim() === label,
      );
      assert.ok(button, `expected a "${label}" button`);
      await act(async () => {
        button.click();
      });
    },
    prompt: () => host.querySelector('[role="dialog"]')?.textContent ?? null,
  };
}

test('a settled save lets the navigation through without asking', async (t) => {
  const shell = await mount(t, async () => 'allow');
  let allowed = false;
  await act(async () => {
    allowed = await shell.confirmLeave();
  });
  assert.equal(allowed, true);
  assert.equal(shell.prompt(), null, 'nothing to ask about');
});

test('a refused guard asks, and Stay keeps the person where they are', async (t) => {
  const shell = await mount(t, async () => 'unsaved');
  let settled: boolean | null = null;
  await act(async () => {
    void shell.confirmLeave().then((result) => {
      settled = result;
    });
  });

  assert.match(shell.prompt() ?? '', /Leave without saving\?/);
  await shell.click('Stay');
  assert.equal(settled, false, 'the navigation is cancelled');
  assert.equal(shell.prompt(), null, 'and the question goes away');
});

test('the person can always choose to leave anyway', async (t) => {
  // Failing closed without this would trap someone in a window whose surface
  // can never settle, which is a worse bug than the one it prevents.
  const shell = await mount(t, async () => 'unsaved');
  let settled: boolean | null = null;
  await act(async () => {
    void shell.confirmLeave().then((result) => {
      settled = result;
    });
  });

  await shell.click('Leave without saving');
  assert.equal(settled, true, 'leaving is available, but only as a decision');
});

test('a turn that could not be stopped is not offered as something to discard', async (t) => {
  // Leaving settles unsaved text: the text is gone and nothing is left running.
  // Leaving settles nothing about an agent that would not stop, so offering it
  // here would abandon a session that may still be writing to the plan.
  const shell = await mount(t, async () => 'termination_unknown');
  let settled: boolean | null = null;
  await act(async () => {
    void shell.confirmLeave().then((result) => {
      settled = result;
    });
  });

  const prompt = shell.prompt() ?? '';
  assert.match(prompt, /couldn't confirm the agent stopped/);
  assert.doesNotMatch(prompt, /Leave without saving/, 'discarding cannot settle this');
  await shell.click('Got it');
  assert.equal(settled, false, 'the navigation is cancelled either way');
});

test('a guard that throws is not treated as permission', async (t) => {
  const shell = await mount(t, async () => {
    throw new Error('the surface is broken');
  });
  let settled: boolean | null = null;
  await act(async () => {
    void shell.confirmLeave().then((result) => {
      settled = result;
    });
  });

  assert.equal(settled, null, 'a thrown guard must not silently allow the navigation');
  assert.match(shell.prompt() ?? '', /couldn't confirm your changes were saved/);
  await shell.click('Stay');
  assert.equal(settled, false);
});

test('a guard that never settles is bounded, then asked about', async (t) => {
  const shell = await mount(t, () => new Promise<LeaveDecision>(() => undefined));
  let settled: boolean | null = null;
  await act(async () => {
    void shell.confirmLeave().then((result) => {
      settled = result;
    });
  });

  assert.equal(shell.prompt(), null, 'it waits rather than asking immediately');
  await act(async () => {
    await new Promise((resolve) => browser.setTimeout(resolve, GUARD_TIMEOUT_MS + 20));
  });

  assert.match(shell.prompt() ?? '', /couldn't confirm/, 'the wait is bounded');
  await shell.click('Leave without saving');
  assert.equal(settled, true);
});

test('a departed surface cannot block the next navigation', async (t) => {
  const host = browser.document.createElement('div');
  const root = createRoot(host as unknown as HTMLElement);
  const shell: { confirmLeave: (() => Promise<boolean>) | null } = { confirmLeave: null };

  function Surface(): null {
    useLeaveGuard(async () => 'unsaved');
    return null;
  }
  function Shell({ showSurface }: { showSurface: boolean }): React.ReactNode {
    shell.confirmLeave = useConfirmLeave();
    return showSurface ? createElement(Surface) : null;
  }

  await act(async () => {
    root.render(
      createElement(NavigationGuardProvider, null, createElement(Shell, { showSurface: true })),
    );
  });
  // The surface goes away, taking its claim on the gate with it.
  await act(async () => {
    root.render(
      createElement(NavigationGuardProvider, null, createElement(Shell, { showSurface: false })),
    );
  });
  t.after(async () => {
    await act(async () => root.unmount());
  });

  let allowed = false;
  await act(async () => {
    allowed = await shell.confirmLeave!();
  });
  assert.equal(allowed, true, 'an unmounted surface must not keep refusing');
});

test('navigation is implemented by bounded final owners', () => {
  const publicPort = readFileSync(new URL('../ui/app/console/navigation/public.ts', import.meta.url), 'utf8');
  const provider = readFileSync(new URL('../ui/app/console/navigation/NavigationGuardProvider.tsx', import.meta.url), 'utf8');
  const prompt = readFileSync(new URL('../ui/app/console/navigation/components/LeavePrompt.tsx', import.meta.url), 'utf8');
  const hook = readFileSync(new URL('../ui/components/navigation-guard/useLeaveGuard.ts', import.meta.url), 'utf8');

  assert.match(publicPort, /NavigationGuardProvider/);
  for (const source of [provider, prompt, hook]) {
    assert.ok(source.split('\n').length < 200);
    assert.ok(!source.includes('console/'));
  }
});
