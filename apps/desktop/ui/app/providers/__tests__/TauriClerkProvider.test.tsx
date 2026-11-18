import type { ClerkUIConstructor, ClerkUIInstance, ComponentControls } from '@clerk/shared/ui';
import { StrictMode, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  CLERK_UI_LOAD_TIMEOUT_MS,
  createClerkUiCoordinator,
  useClerkAccountProfile,
  type ClerkUiScriptLoader,
} from '../../../platform/clerk/clerk-account-ui.js';
import { clearAuthStorageFailure } from '../../../platform/clerk/clerk-storage-state.js';
import { TauriClerkProvider, resetTauriClerkForTests } from '../TauriClerkProvider.js';

type ResourceSnapshot = { client: object; session: object | null; user: { id: string } | null; organization: null };

const harness = vi.hoisted(() => {
  const defaultLoadClerkUIScript = vi.fn();
  const instances: FakeClerk[] = [];
  const register = (instance: FakeClerk) => { instances.push(instance); };

  class FakeClerk {
    publishableKey: string;
    loaded = false;
    status: 'loading' | 'ready' = 'loading';
    user: { id: string } | null = { id: 'user_1' };
    session: object | null = { id: 'sess_user_1' };
    client = { signedInSessions: [] };
    organization = null;
    options: Record<string, unknown> = {};
    uiInstance: ClerkUIInstance | undefined;
    __internal_lastEmittedResources: ResourceSnapshot | undefined;
    readonly #listeners = new Set<(resources: ResourceSnapshot) => void>();
    readonly #statusListeners = new Set<(status: string) => void>();

    constructor(publishableKey: string) {
      this.publishableKey = publishableKey;
      register(this);
    }
    __internal_onBeforeRequest = vi.fn();
    on = (event: string, cb: (status: string) => void, opts?: { notify?: boolean }) => {
      if (event !== 'status') return;
      this.#statusListeners.add(cb);
      if (opts?.notify) cb(this.status);
    };
    off = (event: string, cb: (status: string) => void) => {
      if (event === 'status') this.#statusListeners.delete(cb);
    };
    addListener = (listener: (resources: ResourceSnapshot) => void, opts?: { skipInitialEmit?: boolean }) => {
      this.#listeners.add(listener);
      if (!opts?.skipInitialEmit && this.__internal_lastEmittedResources) listener(this.__internal_lastEmittedResources);
      return () => { this.#listeners.delete(listener); };
    };
    async load(opts: Record<string, unknown> & { ui?: { ClerkUI?: ClerkUIConstructor } }): Promise<void> {
      this.options = opts;
      if (opts.ui?.ClerkUI) this.uiInstance = new opts.ui.ClerkUI(() => this as never, () => null, opts, {} as never);
      this.loaded = true;
      this.status = 'ready';
      this.#emitResources();
      for (const cb of this.#statusListeners) cb('ready');
    }
    __internal_updateProps = (props: { appearance?: unknown; options?: Record<string, unknown> }) =>
      this.uiInstance?.ensureMounted().then((c) => c.updateProps({ ...props, options: { ...this.options, ...props.options } }));
    openUserProfile = vi.fn((props?: unknown) => {
      void this.uiInstance?.ensureMounted({ preloadHint: 'UserProfile' }).then((c) => c.openModal('userProfile', props ?? {}));
    });
    setUser(user: { id: string } | null): void {
      this.user = user;
      this.session = user ? { id: `sess_${user.id}` } : null;
      this.#emitResources();
    }
    #emitResources(): void {
      const snapshot: ResourceSnapshot = { client: this.client, session: this.session, user: this.user, organization: null };
      this.__internal_lastEmittedResources = snapshot;
      for (const listener of this.#listeners) listener(snapshot);
    }
  }

  return { FakeClerk, defaultLoadClerkUIScript, getClerk: () => instances.at(-1) ?? null, resetClerk: () => { instances.length = 0; } };
});

vi.mock('@clerk/clerk-js', () => ({ Clerk: harness.FakeClerk }));
vi.mock('@clerk/shared/loadClerkJsScript', async (importOriginal) => ({
  ...await importOriginal<typeof import('@clerk/shared/loadClerkJsScript')>(),
  loadClerkUIScript: harness.defaultLoadClerkUIScript,
}));
vi.mock('../../../platform/tauri/auth.js', () => ({ getClerkAuthEpoch: vi.fn(async () => 1) }));

function installMockClerkUiCtor() {
  const events: string[] = [];
  const controls: ComponentControls = {
    mountComponent: vi.fn(), unmountComponent: vi.fn(), closeModal: vi.fn(), openDrawer: vi.fn(),
    closeDrawer: vi.fn(), prefetch: vi.fn(), mountImpersonationFab: vi.fn(),
    updateProps: vi.fn((params) => {
      if ('appearance' in params) events.push('updateProps:appearance');
      if ('options' in params) events.push('updateProps:options');
    }),
    openModal: vi.fn((modal) => { events.push(`openModal:${modal}`); }),
  };
  const ensureMounted = vi.fn(async () => controls);
  class RealClerkUI implements ClerkUIInstance {
    static version = '1.0.0';
    version = '1.0.0';
    ensureMounted = ensureMounted;
  }
  return { RealClerkUI: RealClerkUI as unknown as ClerkUIConstructor, controls, ensureMounted, events };
}

function ProfileTrigger(): React.JSX.Element {
  const { opening, openUserProfile } = useClerkAccountProfile();
  return <button type="button" disabled={opening} onClick={() => void openUserProfile()}>{opening ? 'Opening...' : 'Manage account'}</button>;
}

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  clearAuthStorageFailure();
  resetTauriClerkForTests();
  harness.resetClerk();
  delete window.__internal_ClerkUICtor;
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove(); delete window.__internal_ClerkUICtor; resetTauriClerkForTests();
  vi.clearAllMocks(); vi.useRealTimers();
});

const renderProvider = (scriptLoader: ClerkUiScriptLoader, appearance = { variables: { colorPrimary: 'var(--primary)' } }) =>
  act(async () => root.render(
    <StrictMode>
      <TauriClerkProvider publishableKey="pk_test_Y2xlcmsuZXhhbXBsZS5jb20k" appearance={appearance}
        __internal_clerkUIUrl="https://clerk.example/ui.js" __internal_scriptLoader={scriptLoader}>
        <ProfileTrigger />
      </TauriClerkProvider>
    </StrictMode>,
  ));

test('cold StrictMode mount buffers props with 0 script loads and replays before opening on first click', async () => {
  const ui = installMockClerkUiCtor();
  const scriptLoader = vi.fn<ClerkUiScriptLoader>(async () => { window.__internal_ClerkUICtor = ui.RealClerkUI; });
  await renderProvider(scriptLoader);
  expect(scriptLoader).not.toHaveBeenCalled();
  expect(harness.defaultLoadClerkUIScript).not.toHaveBeenCalled();

  await act(async () => { host.querySelector('button')!.click(); });
  expect(scriptLoader).toHaveBeenCalledTimes(1);
  expect(scriptLoader).toHaveBeenCalledWith(expect.objectContaining({
    __internal_clerkUIUrl: 'https://clerk.example/ui.js',
    scriptLoadTimeout: CLERK_UI_LOAD_TIMEOUT_MS,
  }));
  expect(ui.ensureMounted).toHaveBeenCalledWith({ preloadHint: 'UserProfile' });
  expect(ui.controls.updateProps).toHaveBeenCalledWith({ appearance: { variables: { colorPrimary: 'var(--primary)' } } });
  expect(ui.controls.updateProps).toHaveBeenCalledWith(expect.objectContaining({ options: expect.any(Object) }));
  expect(ui.events).toEqual(['updateProps:appearance', 'updateProps:options', 'openModal:userProfile']);
});

test('deduplicates concurrent openUserProfile calls into a single script load', async () => {
  const ui = installMockClerkUiCtor();
  let finishLoad!: () => void;
  const scriptLoader = vi.fn<ClerkUiScriptLoader>(() => new Promise<void>((resolve) => {
    finishLoad = () => { window.__internal_ClerkUICtor = ui.RealClerkUI; resolve(); };
  }));
  await renderProvider(scriptLoader);
  const button = host.querySelector<HTMLButtonElement>('button')!;
  await act(async () => { button.click(); button.click(); });
  expect(scriptLoader).toHaveBeenCalledTimes(1);
  expect(button.textContent).toBe('Opening...');
  await act(async () => { finishLoad(); });
  expect(harness.getClerk()?.openUserProfile).toHaveBeenCalledTimes(1);
  expect(button.textContent).toBe('Manage account');
});

test('surfaces ErrorNotice on 8s timeout or rejection and recovers cleanly on Try again', async () => {
  const ui = installMockClerkUiCtor();
  let attempt = 0;
  const scriptLoader = vi.fn<ClerkUiScriptLoader>(() => {
    attempt += 1;
    if (attempt === 1) return new Promise<void>(() => undefined);
    if (attempt === 2) return Promise.reject(new Error('offline'));
    window.__internal_ClerkUICtor = ui.RealClerkUI;
    return Promise.resolve();
  });
  await renderProvider(scriptLoader);
  await act(async () => { host.querySelector('button')!.click(); });
  await act(async () => { await vi.advanceTimersByTimeAsync(CLERK_UI_LOAD_TIMEOUT_MS); });
  expect(host.querySelector('[data-error-notice]')?.parentElement?.classList.contains('z-[90]')).toBe(true);
  expect(host.querySelector('[data-error-notice]')?.textContent).toContain("Couldn't open account settings");
  expect(host.querySelector('[data-error-notice]')?.textContent).toContain('Check your connection and try again.');

  const tryAgain = () => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Try again')!;
  await act(async () => { tryAgain().click(); });
  expect(host.querySelector('[data-error-notice]')?.textContent).toContain("Account settings still couldn't be opened. Check your connection and try again.");

  await act(async () => { tryAgain().click(); });
  expect(scriptLoader).toHaveBeenCalledTimes(3);
  expect(host.querySelector('[data-error-notice]')).toBeNull();
  expect(ui.controls.openModal).toHaveBeenCalledWith('userProfile', expect.any(Object));
});

test('fences stale in-flight loads across account switch and sign-out', async () => {
  const ui = installMockClerkUiCtor();
  const resolvers: Array<() => void> = [];
  const scriptLoader = vi.fn<ClerkUiScriptLoader>(() => new Promise<void>((resolve) => {
    resolvers.push(() => { window.__internal_ClerkUICtor = ui.RealClerkUI; resolve(); });
  }));
  await renderProvider(scriptLoader);
  await act(async () => { host.querySelector('button')!.click(); });
  await act(async () => { harness.getClerk()?.setUser({ id: 'user_2' }); });
  expect(host.querySelector('button')?.textContent).toBe('Manage account');
  await act(async () => { resolvers.shift()?.(); });
  expect(harness.getClerk()?.openUserProfile).not.toHaveBeenCalled();

  delete window.__internal_ClerkUICtor;
  resetTauriClerkForTests();
  await renderProvider(scriptLoader);
  await act(async () => { host.querySelector('button')!.click(); });
  await act(async () => { harness.getClerk()?.setUser(null); });
  await act(async () => { resolvers.shift()?.(); });
  expect(harness.getClerk()?.openUserProfile).not.toHaveBeenCalled();
});

test('secondary preloadHint times out after 8s and does not poison retries on timeout or failure', async () => {
  const ui = installMockClerkUiCtor();
  let secondaryAttempt = 0;
  ui.ensureMounted.mockImplementation((opts?: { preloadHint?: string }) => {
    if (opts?.preloadHint === 'OrganizationProfile') {
      secondaryAttempt += 1;
      if (secondaryAttempt === 1) return new Promise<ComponentControls>(() => undefined);
      if (secondaryAttempt === 2) return Promise.reject(new Error('offline'));
    }
    return Promise.resolve(ui.controls);
  });
  const coordinator = createClerkUiCoordinator('pk_test_123', {}, async () => {
    window.__internal_ClerkUICtor = ui.RealClerkUI;
  });
  const lazyInstance = new coordinator.ClerkUI(() => ({}) as never, () => null, {}, {} as never);

  await expect(lazyInstance.ensureMounted({ preloadHint: 'UserProfile' })).resolves.toBe(ui.controls);

  let timedOut: unknown;
  const hungFlight = lazyInstance.ensureMounted({ preloadHint: 'OrganizationProfile' }).catch((e) => { timedOut = e; });
  await vi.advanceTimersByTimeAsync(CLERK_UI_LOAD_TIMEOUT_MS);
  await hungFlight;
  expect(timedOut).toBeInstanceOf(Error);

  await expect(lazyInstance.ensureMounted({ preloadHint: 'OrganizationProfile' })).rejects.toThrow('offline');
  await expect(lazyInstance.ensureMounted({ preloadHint: 'OrganizationProfile' })).resolves.toBe(ui.controls);
  expect(secondaryAttempt).toBe(3);
});
