import { useCallback, useEffect, useRef, useState } from 'react';

import { showErrorToast } from '../../../../components/toast.js';
import {
  browserPasswordAnswer,
  browserPasswordFill,
  browserPasswordsForTab,
  onBrowserPasswordOffer,
  type BrowserPasswordOffer,
  type BrowserSavedLogin,
} from '../../../../platform/tauri/browser-data.js';

function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return '';
  }
}

/**
 * The saved-password state of one browser tab, for the address-bar key.
 *
 * `offer` is a sign-in the page just submitted ("Save password?"), pushed by
 * native code; it opens the popover once. `logins` are saved logins for the
 * site the tab is on, re-read whenever the site changes.
 */
export function usePasswordPrompt(label: string, url: string) {
  const [offer, setOffer] = useState<BrowserPasswordOffer | null>(null);
  const [logins, setLogins] = useState<BrowserSavedLogin[]>([]);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const origin = originOf(url);
  const sequence = useRef(0);

  const refresh = useCallback((): void => {
    const current = ++sequence.current;
    void browserPasswordsForTab(label)
      .then((next) => { if (current === sequence.current) setLogins(next); })
      .catch(() => { if (current === sequence.current) setLogins([]); });
  }, [label]);

  useEffect(() => {
    refresh();
  }, [origin, refresh]);

  useEffect(() => {
    let stop: (() => void) | undefined;
    let disposed = false;
    void onBrowserPasswordOffer(label, (next) => {
      setOffer(next);
      setError(null);
      setOpen(true);
    }).then((unlisten) => {
      if (disposed) unlisten();
      else stop = unlisten;
    });
    return () => {
      disposed = true;
      stop?.();
    };
  }, [label]);

  const answer = useCallback((save: boolean): void => {
    if (!offer) return;
    setError(null);
    void browserPasswordAnswer(label, offer.id, save)
      .then(() => {
        setOffer(null);
        setOpen(false);
        if (save) refresh();
      })
      .catch(() => {
        const message = 'Could not save the password. Try again.';
        setError(message);
        showErrorToast(message, 'browser:password-save');
      });
  }, [label, offer, refresh]);

  const fill = useCallback((id: string): void => {
    setError(null);
    void browserPasswordFill(label, id)
      .then(() => setOpen(false))
      .catch(() => {
        const message = 'Could not fill the password. Try again.';
        setError(message);
        showErrorToast(message, 'browser:password-fill');
      });
  }, [label]);

  const toggle = useCallback((): void => setOpen((value) => !value), []);
  const close = useCallback((): void => setOpen(false), []);

  return {
    offer,
    logins,
    open,
    error,
    visible: offer !== null || logins.length > 0,
    toggle,
    close,
    answer,
    fill,
  };
}
