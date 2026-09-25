import { useCallback, useEffect, useState } from 'react';

import {
  browserPasswordDelete,
  browserPasswordsList,
  type BrowserSavedLogin,
} from '../../../platform/tauri/browser-data.js';
import { hostOf } from './model/format.js';

/**
 * The saved-password list for Settings. Loads when opened; a delete removes
 * the row at once and puts it back if native code refuses.
 */
export function useSavedPasswords(open: boolean) {
  const [logins, setLogins] = useState<BrowserSavedLogin[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let current = true;
    setLoading(true);
    setError(null);
    void browserPasswordsList()
      .then((next) => { if (current) setLogins(next); })
      .catch(() => { if (current) setError('Exec could not load your saved passwords. Try again.'); })
      .finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [open]);

  const remove = useCallback((login: BrowserSavedLogin): void => {
    setError(null);
    setLogins((rows) => rows.filter((row) => row.id !== login.id));
    void browserPasswordDelete(login.id).catch((cause: unknown) => {
      setLogins((rows) => [...rows, login].sort((a, b) => hostOf(a.origin).localeCompare(hostOf(b.origin))));
      setError(cause instanceof Error ? cause.message : 'Could not delete that password. Try again.');
    });
  }, []);

  return { logins, loading, error, remove };
}
