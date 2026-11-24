import { useCallback, useState } from 'react';

import { cancelConsoleClose, quitExec } from '../../../platform/tauri/app.js';
import { useCoreEvent } from '../../../components/hooks/index.js';

export interface QuitConfirmation {
  confirmQuit: () => Promise<void>;
  handleQuitConfirmationOpenChange: (open: boolean) => void;
  isQuitConfirmOpen: boolean;
}

/** Owns the native close request and explicit controlled shutdown. */
export function useQuitConfirmation(): QuitConfirmation {
  const [isQuitConfirmOpen, setIsQuitConfirmOpen] = useState(false);

  const cancelQuitConfirmation = useCallback((): void => {
    setIsQuitConfirmOpen(false);
    void cancelConsoleClose().catch(() => undefined);
  }, []);
  const confirmQuit = useCallback((): Promise<void> => {
    setIsQuitConfirmOpen(false);
    return quitExec();
  }, []);
  const handleQuitConfirmationOpenChange = useCallback((open: boolean): void => {
    if (!open) cancelQuitConfirmation();
  }, [cancelQuitConfirmation]);

  useCoreEvent('window:close-requested', () => setIsQuitConfirmOpen(true));
  useCoreEvent('window:close-cancelled', () => setIsQuitConfirmOpen(false));

  return { confirmQuit, handleQuitConfirmationOpenChange, isQuitConfirmOpen };
}
