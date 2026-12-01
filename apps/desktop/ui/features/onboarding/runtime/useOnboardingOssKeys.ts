import { useCallback, useState } from 'react';

import {
  type OssProvidersPatch,
  type OssProvidersStatus,
} from '../../../platform/oss/oss-providers.js';
import { useOssProviders } from '../../../platform/oss/useOssProviders.js';

export type OssProviderId = 'gemini' | 'openrouter';

export interface OnboardingOssKeysState {
  status: OssProvidersStatus | null;
  loading: boolean;
  saving: boolean;
  geminiDraft: string;
  openrouterDraft: string;
  focusedProvider: OssProviderId | null;
  showGemini: boolean;
  showOpenrouter: boolean;
  hasDrafts: boolean;
  saveError: string | null;
  setGeminiDraft: (value: string) => void;
  setOpenrouterDraft: (value: string) => void;
  setFocusedProvider: (provider: OssProviderId | null) => void;
  toggleShowGemini: () => void;
  toggleShowOpenrouter: () => void;
  clearDrafts: () => void;
  saveDrafts: () => Promise<boolean>;
}

const INVALID_KEY_ERROR = 'Enter a valid API key without line breaks (up to 512 characters).';
const SAVE_FAILED_ERROR = "Couldn't save provider keys right now. Try again.";

/**
 * Owns draft inputs, visibility toggles, focus tracking, and save/skip behavior for the
 * Open-Source Mode API keys onboarding step. Performs zero IPC calls in Commercial mode.
 */
export function useOnboardingOssKeys(): OnboardingOssKeysState {
  const providers = useOssProviders();
  const [geminiDraft, setGeminiDraftState] = useState('');
  const [openrouterDraft, setOpenrouterDraftState] = useState('');
  const [focusedProvider, setFocusedProvider] = useState<OssProviderId | null>(null);
  const [showGemini, setShowGemini] = useState(false);
  const [showOpenrouter, setShowOpenrouter] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [failedSave, setFailedSave] = useState(false);

  const setGeminiDraft = useCallback((value: string): void => {
    setGeminiDraftState(value);
    setLocalError(null);
    setFailedSave(false);
  }, []);

  const setOpenrouterDraft = useCallback((value: string): void => {
    setOpenrouterDraftState(value);
    setLocalError(null);
    setFailedSave(false);
  }, []);

  const toggleShowGemini = useCallback((): void => {
    setShowGemini((current) => !current);
  }, []);

  const toggleShowOpenrouter = useCallback((): void => {
    setShowOpenrouter((current) => !current);
  }, []);

  const clearDrafts = useCallback((): void => {
    setGeminiDraftState('');
    setOpenrouterDraftState('');
    setShowGemini(false);
    setShowOpenrouter(false);
    setLocalError(null);
    setFailedSave(false);
  }, []);

  const saveDrafts = useCallback(async (): Promise<boolean> => {
    const trimmedGemini = geminiDraft.trim();
    const trimmedOpenrouter = openrouterDraft.trim();
    const patch: OssProvidersPatch = {};
    if (trimmedGemini !== '') {
      if (trimmedGemini.length > 512 || /[\r\n\0]/.test(trimmedGemini)) {
        setLocalError(INVALID_KEY_ERROR);
        return false;
      }
      patch.geminiApiKey = trimmedGemini;
    }
    if (trimmedOpenrouter !== '') {
      if (trimmedOpenrouter.length > 512 || /[\r\n\0]/.test(trimmedOpenrouter)) {
        setLocalError(INVALID_KEY_ERROR);
        return false;
      }
      patch.openrouterApiKey = trimmedOpenrouter;
    }
    if (patch.geminiApiKey === undefined && patch.openrouterApiKey === undefined) {
      return true;
    }

    setLocalError(null);
    setFailedSave(false);
    const updated = await providers.save(patch);
    if (updated === null) {
      setFailedSave(true);
      return false;
    }

    setGeminiDraftState('');
    setOpenrouterDraftState('');
    setShowGemini(false);
    setShowOpenrouter(false);
    return true;
  }, [geminiDraft, openrouterDraft, providers]);

  const hasDrafts = geminiDraft.trim() !== '' || openrouterDraft.trim() !== '';
  const saveError = localError ?? (failedSave ? (providers.error ?? SAVE_FAILED_ERROR) : null);

  return {
    status: providers.status,
    loading: providers.loading,
    saving: providers.saving,
    geminiDraft,
    openrouterDraft,
    focusedProvider,
    showGemini,
    showOpenrouter,
    hasDrafts,
    saveError,
    setGeminiDraft,
    setOpenrouterDraft,
    setFocusedProvider,
    toggleShowGemini,
    toggleShowOpenrouter,
    clearDrafts,
    saveDrafts,
  };
}
