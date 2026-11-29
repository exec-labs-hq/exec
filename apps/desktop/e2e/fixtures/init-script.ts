import { windowLabelForURL } from './window-label.js';

/**
 * Browser init script injected via `context.addInitScript` before any application
 * bundle executes. Installs Tauri v2 internals, scoped event dispatch, Channel
 * callbacks, and a deterministic offline Clerk UI constructor.
 */
export interface TauriInitScriptOptions {
  onboardingUserId?: string | null;
}

export function createTauriInitScript(options: TauriInitScriptOptions = {}): string {
  const onboardingUserId = options.onboardingUserId ? String(options.onboardingUserId) : null;
  return `(() => {
    if (window.__TAURI_INTERNALS__) return;

    const onboardingUserId = ${JSON.stringify(onboardingUserId)};
    if (onboardingUserId) {
      try {
        const protocol = window.location?.protocol || '';
        const origin = String(window.location?.origin || '');
        if (protocol === 'http:' || protocol === 'https:' || origin.startsWith('http://') || origin.startsWith('https://')) {
          const key = 'exec.onboarding.v1:' + onboardingUserId;
          if (window.localStorage.getItem(key) === null) {
            window.localStorage.setItem(key, 'done');
          }
        }
      } catch {}
    }

    const deriveLabel = ${windowLabelForURL.toString()};
    const currentLabel = deriveLabel(window.location.href);
    let nextCallbackId = 1;
    let nextEventId = 1;
    const callbacks = new Map();
    const listeners = new Map();

    const serializeArg = (value) => {
      if (value === null || value === undefined) return value;
      if (typeof value === 'object') {
        if (typeof value.__TAURI_TO_IPC_KEY__ === 'function') {
          return value.__TAURI_TO_IPC_KEY__();
        }
        if (Array.isArray(value)) {
          return value.map(serializeArg);
        }
        const out = {};
        for (const [k, v] of Object.entries(value)) {
          out[k] = serializeArg(v);
        }
        return out;
      }
      return value;
    };

    const runCallback = (id, data) => {
      const entry = callbacks.get(id);
      if (!entry) return;
      if (entry.once) callbacks.delete(id);
      entry.fn(data);
    };

    window.isTauri = true;
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
      unregisterListener(event, eventId) {
        const map = listeners.get(event);
        if (map) map.delete(eventId);
      },
    };

    window.__TAURI_INTERNALS__ = {
      metadata: {
        currentWindow: { label: currentLabel },
        currentWebview: { label: currentLabel },
        windows: [{ label: 'console' }, { label: 'auth' }],
        webviews: [
          { windowLabel: 'console', label: 'console' },
          { windowLabel: 'auth', label: 'auth' },
        ],
      },
      transformCallback(fn, once = false) {
        const id = nextCallbackId++;
        callbacks.set(id, { fn, once: Boolean(once) });
        return id;
      },
      unregisterCallback(id) {
        callbacks.delete(id);
      },
      runCallback,
      convertFileSrc(filePath, protocol = 'asset') {
        return protocol + '://localhost/' + encodeURIComponent(String(filePath));
      },
      async invoke(cmd, args = {}) {
        const cleanArgs = serializeArg(args);
        if (cmd === 'plugin:event|listen') {
          const eventId = nextEventId++;
          const eventName = String(cleanArgs.event || '');
          let map = listeners.get(eventName);
          if (!map) {
            map = new Map();
            listeners.set(eventName, map);
          }
          map.set(eventId, {
            callbackId: Number(cleanArgs.handler),
            target: cleanArgs.target || { kind: 'Any' },
          });
          await window.__exec_e2e_bridge_invoke(currentLabel, cmd, {
            event: eventName,
            eventId,
            target: cleanArgs.target || { kind: 'Any' },
          });
          return eventId;
        }
        if (cmd === 'plugin:event|unlisten') {
          const eventName = String(cleanArgs.event || '');
          const eventId = Number(cleanArgs.eventId);
          const map = listeners.get(eventName);
          if (map && map.has(eventId)) {
            const entry = map.get(eventId);
            callbacks.delete(entry.callbackId);
            map.delete(eventId);
          }
          await window.__exec_e2e_bridge_invoke(currentLabel, cmd, {
            event: eventName,
            eventId,
          });
          return null;
        }
        const envelope = await window.__exec_e2e_bridge_invoke(currentLabel, cmd, cleanArgs);
        if (envelope && envelope.ok === false) {
          throw envelope.error;
        }
        return envelope ? envelope.value : undefined;
      },
    };

    window.__exec_e2e_deliver_event = (event, payload, targetLabel) => {
      const map = listeners.get(event);
      if (!map) return;
      for (const [eventId, entry] of [...map.entries()]) {
        const target = entry.target || { kind: 'Any' };
        if (targetLabel && target.kind !== 'Any' && target.label !== targetLabel) {
          continue;
        }
        runCallback(entry.callbackId, {
          event,
          id: eventId,
          windowLabel: currentLabel,
          payload,
        });
      }
    };

    window.__exec_e2e_deliver_channel = (callbackId, rawMessage) => {
      runCallback(Number(callbackId), rawMessage);
    };

    window.__exec_e2e_listener_count = (event) => {
      if (event) return listeners.get(event)?.size ?? 0;
      let total = 0;
      for (const map of listeners.values()) total += map.size;
      return total;
    };

    class OfflineClerkUI {
      static version = '1.27.2';
      constructor(getClerk) {
        this.getClerk = getClerk;
      }
      async ensureMounted() {
        return {
          openModal: (name) => {
            let modal = document.querySelector('[data-testid="clerk-user-profile-modal"]');
            if (!modal) {
              modal = document.createElement('div');
              modal.setAttribute('role', 'dialog');
              modal.setAttribute('aria-label', name === 'userProfile' ? 'Account profile' : String(name));
              modal.setAttribute('data-testid', 'clerk-user-profile-modal');
              modal.style.cssText = 'position:fixed;inset:0;z-index:9999;display:flex;align-items:center;justify-content:center;';
              modal.innerHTML = '<div class="p-4"><h2>Account profile</h2><button type="button" data-testid="close-clerk-modal">Close</button></div>';
              modal.querySelector('[data-testid="close-clerk-modal"]')?.addEventListener('click', () => modal.remove());
              document.body.appendChild(modal);
            }
          },
          closeModal: () => {
            document.querySelector('[data-testid="clerk-user-profile-modal"]')?.remove();
          },
          openDrawer: () => {},
          closeDrawer: () => {},
          mountComponent: ({ name, node }) => {
            if (node) node.setAttribute('data-clerk-component', String(name));
          },
          unmountComponent: ({ node }) => {
            if (node) node.innerHTML = '';
          },
          updateProps: () => {},
          prefetch: () => {},
          mountImpersonationFab: () => {},
        };
      }
    }
    const origFetch = window.fetch.bind(window);
    window.fetch = (input, init) => {
      if (typeof input === 'string' && input.startsWith('exec-studio://')) {
        return origFetch(window.location.origin + '/__exec_studio_media__/' + input.slice('exec-studio://'.length), init);
      }
      return origFetch(input, init);
    };

    window.__internal_ClerkUICtor = OfflineClerkUI;
  })();`;
}
