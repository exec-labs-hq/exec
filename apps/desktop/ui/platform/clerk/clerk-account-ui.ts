import { useClerk } from '@clerk/react';
import { loadClerkUIScript, type LoadClerkUIScriptOptions } from '@clerk/shared/loadClerkJsScript';
import type { ClerkUIConstructor, ClerkUIInstance, ComponentControls } from '@clerk/shared/ui';
import { createContext, useContext } from 'react';
import { execClerkAppearance } from './clerk-appearance.js';

export const CLERK_UI_LOAD_TIMEOUT_MS = 8_000;

export type ClerkUiScriptLoader = (opts: LoadClerkUIScriptOptions) => Promise<unknown>;
export type ClerkUiScriptOptions = Omit<LoadClerkUIScriptOptions, 'publishableKey' | 'scriptLoadTimeout'>;

export interface ClerkUiCoordinator {
  ClerkUI: ClerkUIConstructor;
  preloadUserProfile: () => Promise<void>;
  updateOptions: (next: ClerkUiScriptOptions) => void;
}

export interface ClerkAccountUiValue {
  opening: boolean;
  openUserProfile: () => Promise<void>;
}

export const ClerkAccountUiContext = createContext<ClerkAccountUiValue | null>(null);

type ClerkUiCtorArgs = ConstructorParameters<ClerkUIConstructor>;
type UpdatePropsParams = Parameters<ComponentControls['updateProps']>[0];

function raceWithTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('Clerk account UI load timed out')), timeoutMs);
  });
  return Promise.race([promise, deadline]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

export function createClerkUiCoordinator(
  publishableKey: string,
  initialOptions: ClerkUiScriptOptions = {},
  scriptLoader: ClerkUiScriptLoader = loadClerkUIScript,
): ClerkUiCoordinator {
  let currentOptions = initialOptions;
  let ctorArgs: ClerkUiCtorArgs | undefined;
  const ctorArgsWaiters: Array<(args: ClerkUiCtorArgs) => void> = [];
  let hasBufferedAppearance = false;
  let bufferedAppearance: UpdatePropsParams['appearance'];
  let hasBufferedOptions = false;
  let bufferedOptions: UpdatePropsParams['options'];
  let ctorPromise: Promise<ClerkUIConstructor> | undefined;
  let realControlsPromise: Promise<ComponentControls> | undefined;
  let initialPreloadHint: string | undefined;
  let resolvedControls: ComponentControls | undefined;
  let realInstance: ClerkUIInstance | undefined;
  const loadedPreloadHints = new Set<string>();
  const inFlightPreloadHints = new Map<string, Promise<ComponentControls>>();

  const waitForCtorArgs = (timeoutMs: number): Promise<ClerkUiCtorArgs> =>
    ctorArgs
      ? Promise.resolve(ctorArgs)
      : raceWithTimeout(new Promise<ClerkUiCtorArgs>((resolve) => { ctorArgsWaiters.push(resolve); }), timeoutMs);

  const loadCtor = (timeoutMs: number): Promise<ClerkUIConstructor> => {
    if (!ctorPromise) {
      let scriptCall: Promise<unknown>;
      try {
        scriptCall = scriptLoader({ ...currentOptions, publishableKey, scriptLoadTimeout: CLERK_UI_LOAD_TIMEOUT_MS });
      } catch (error) {
        scriptCall = Promise.reject(error);
      }
      ctorPromise = raceWithTimeout(scriptCall, timeoutMs).then(() => {
        if (!window.__internal_ClerkUICtor) throw new Error('Clerk UI constructor unavailable');
        return window.__internal_ClerkUICtor;
      });
    }
    return ctorPromise;
  };

  const loadRealControls = (preloadHint = 'UserProfile'): Promise<ComponentControls> => {
    if (resolvedControls && realInstance) {
      if (loadedPreloadHints.has(preloadHint)) return Promise.resolve(resolvedControls);
      const existingFlight = inFlightPreloadHints.get(preloadHint);
      if (existingFlight) return existingFlight;
      const instance = realInstance;
      const flight = raceWithTimeout(instance.ensureMounted({ preloadHint }), CLERK_UI_LOAD_TIMEOUT_MS)
        .then((controls) => {
          loadedPreloadHints.add(preloadHint);
          resolvedControls = controls;
          return controls;
        })
        .finally(() => {
          if (inFlightPreloadHints.get(preloadHint) === flight) {
            inFlightPreloadHints.delete(preloadHint);
          }
        });
      inFlightPreloadHints.set(preloadHint, flight);
      return flight;
    }
    if (!realControlsPromise) {
      initialPreloadHint = preloadHint;
      const startedAt = Date.now();
      const remainingMs = () => Math.max(1, CLERK_UI_LOAD_TIMEOUT_MS - (Date.now() - startedAt));
      realControlsPromise = (async () => {
        const RealCtor = await loadCtor(CLERK_UI_LOAD_TIMEOUT_MS);
        const args = await waitForCtorArgs(remainingMs());
        const instance = new RealCtor(...args);
        const controls = await raceWithTimeout(instance.ensureMounted({ preloadHint }), remainingMs());
        if (hasBufferedAppearance) controls.updateProps({ appearance: bufferedAppearance });
        if (hasBufferedOptions) controls.updateProps({ options: bufferedOptions });
        realInstance = instance;
        resolvedControls = controls;
        loadedPreloadHints.add(preloadHint);
        return controls;
      })().catch((error: unknown) => {
        ctorPromise = undefined;
        realControlsPromise = undefined;
        initialPreloadHint = undefined;
        realInstance = undefined;
        resolvedControls = undefined;
        loadedPreloadHints.clear();
        inFlightPreloadHints.clear();
        throw error;
      });
    }
    if (preloadHint !== initialPreloadHint) {
      return realControlsPromise.then(() => loadRealControls(preloadHint));
    }
    return realControlsPromise;
  };

  const stubControls: ComponentControls = {
    mountComponent: (params) => { void loadRealControls(params.name).then((c) => c.mountComponent(params)).catch(() => undefined); },
    unmountComponent: (params) => { resolvedControls?.unmountComponent(params); },
    updateProps: (params) => {
      if ('appearance' in params) { hasBufferedAppearance = true; bufferedAppearance = params.appearance; }
      if ('options' in params) { hasBufferedOptions = true; bufferedOptions = params.options; }
      resolvedControls?.updateProps(params);
    },
    openModal: (modal, props) => { void loadRealControls().then((c) => c.openModal(modal, props)).catch(() => undefined); },
    closeModal: (modal, options) => { resolvedControls?.closeModal(modal, options); },
    openDrawer: (drawer, props) => { void loadRealControls().then((c) => c.openDrawer(drawer, props)).catch(() => undefined); },
    closeDrawer: (drawer, options) => { resolvedControls?.closeDrawer(drawer, options); },
    prefetch: () => undefined,
    mountImpersonationFab: () => { void loadRealControls().then((c) => c.mountImpersonationFab()).catch(() => undefined); },
  };

  class LazyClerkUI implements ClerkUIInstance {
    static version = '';
    version = '';
    constructor(...args: ClerkUiCtorArgs) {
      ctorArgs = args;
      for (const resolve of ctorArgsWaiters.splice(0)) resolve(args);
    }
    ensureMounted(opts?: { preloadHint?: string }): Promise<ComponentControls> {
      if (!opts?.preloadHint) return Promise.resolve(resolvedControls ?? stubControls);
      return loadRealControls(opts.preloadHint);
    }
  }

  return {
    ClerkUI: LazyClerkUI,
    preloadUserProfile: () => loadRealControls('UserProfile').then(() => undefined),
    updateOptions: (next) => { currentOptions = next; },
  };
}

const cachedCoordinators = new Map<string, { scriptLoader: ClerkUiScriptLoader; coordinator: ClerkUiCoordinator }>();

export function getOrCreateClerkUiCoordinator(
  publishableKey: string,
  initialOptions: ClerkUiScriptOptions = {},
  scriptLoader: ClerkUiScriptLoader = loadClerkUIScript,
): ClerkUiCoordinator {
  const cached = cachedCoordinators.get(publishableKey);
  if (cached && cached.scriptLoader === scriptLoader) {
    cached.coordinator.updateOptions(initialOptions);
    return cached.coordinator;
  }
  const coordinator = createClerkUiCoordinator(publishableKey, initialOptions, scriptLoader);
  cachedCoordinators.set(publishableKey, { scriptLoader, coordinator });
  return coordinator;
}

export function resetClerkUiCoordinatorsForTests(): void {
  cachedCoordinators.clear();
}

export function useClerkAccountProfile(): ClerkAccountUiValue {
  const context = useContext(ClerkAccountUiContext);
  if (context) return context;
  const clerk = useClerk();
  return { opening: false, openUserProfile: async () => { clerk.openUserProfile(execClerkAppearance()); } };
}
