import { useEffect, useState } from 'react';

import { IconAction } from '../../../../components/IconAction.js';
import { CheckGlyph, EyeClosedGlyph, EyeOpenGlyph } from '../../../../components/icons/index.js';
import { SettingsRowSkeleton } from '../../../../components/skeletons/index.js';
import type { OssProviderFieldStatus, OssProviderId, OssProvidersPatch } from '../../../../platform/oss/oss-providers.js';
import { activeDictationProvider } from '../../../../platform/oss/provider-status.js';
import { useOssProviders } from '../../../../platform/oss/useOssProviders.js';
import { OssRemoveKeyDialog } from './OssRemoveKeyDialog.js';
import {
  SettingsButton,
  SettingsError,
  SettingsGroup,
  SettingsInput,
  SettingsRow,
  SettingsStatus,
} from '../../primitives/public.js';

interface ActiveProviderAction {
  provider: OssProviderId;
  kind: 'save' | 'remove';
}

interface ProviderDescriptor {
  id: OssProviderId;
  title: string;
  description: string;
  unconfiguredPlaceholder: string;
  configuredPlaceholder: string;
  toPatch: (value: string | null) => OssProvidersPatch;
}

const UNCONFIGURED_FIELD: OssProviderFieldStatus = {
  configured: false,
  maskedHint: null,
  source: 'none',
};

const PROVIDERS: readonly ProviderDescriptor[] = [
  {
    id: 'openrouter',
    title: 'OpenRouter',
    description:
      'Enables Memory and Studio AI. When OpenRouter is your only key, Exec also uses it for dictation.',
    unconfiguredPlaceholder: 'sk-or-v1-...',
    configuredPlaceholder: 'Enter a new OpenRouter API key to replace',
    toPatch: (value) => ({ openrouterApiKey: value }),
  },
  {
    id: 'gemini',
    title: 'Google Gemini',
    description:
      'Optional. Enables live voice calls, voice previews, and streaming dictation.',
    unconfiguredPlaceholder: 'AIza...',
    configuredPlaceholder: 'Enter a new Gemini API key to replace',
    toPatch: (value) => ({ geminiApiKey: value }),
  },
];

function formatStatusLabel(field: OssProviderFieldStatus): string {
  if (!field.configured) return 'Not configured';
  return field.maskedHint ? `Configured ${field.maskedHint}` : 'Configured';
}

function formatSourceHint(field: OssProviderFieldStatus): string | null {
  if (!field.configured) return null;
  return field.source === 'env' ? 'Loaded from .env' : 'Saved on this Mac';
}

/** Self-hosted OSS mode API key configuration for Google Gemini and OpenRouter. */
export function OssProvidersSettingsGroup({ focusProvider }: { focusProvider?: OssProviderId | undefined }): React.JSX.Element {
  const { status, loading, saving, error, refresh, save } = useOssProviders();
  const [drafts, setDrafts] = useState<Record<OssProviderId, string>>({ gemini: '', openrouter: '' });
  const [revealed, setRevealed] = useState<Record<OssProviderId, boolean>>({ gemini: false, openrouter: false });
  const [activeAction, setActiveAction] = useState<ActiveProviderAction | null>(null);
  const [savedProvider, setSavedProvider] = useState<OssProviderId | null>(null);
  const [dismissedError, setDismissedError] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState<OssProviderId | null>(null);
  const showSkeleton = loading && !status;
  const dictationProvider = activeDictationProvider(status);

  useEffect(() => {
    if (!focusProvider || showSkeleton) return;
    document.getElementById(`oss-provider-key-${focusProvider}`)?.focus();
  }, [focusProvider, showSkeleton]);

  useEffect(() => {
    if (savedProvider === null) return undefined;
    const timer = window.setTimeout(() => {
      setSavedProvider(null);
    }, 2500);
    return () => {
      window.clearTimeout(timer);
    };
  }, [savedProvider]);

  if (showSkeleton) {
    return (
      <SettingsGroup title="API keys" labelledBy="general-oss-keys-heading">
        <SettingsRowSkeleton count={2} />
      </SettingsGroup>
    );
  }

  const busyAny = saving || activeAction !== null;
  const visibleError = error && error !== dismissedError ? error : null;

  const runAction = async (
    provider: ProviderDescriptor,
    kind: 'save' | 'remove',
    value: string | null,
  ): Promise<void> => {
    if (busyAny) return;
    setActiveAction({ provider: provider.id, kind });
    setSavedProvider(null);
    setDismissedError(null);
    try {
      const updated = await save(provider.toPatch(value));
      if (updated) {
        setDrafts((prev) => ({ ...prev, [provider.id]: '' }));
        setRevealed((prev) => ({ ...prev, [provider.id]: false }));
        if (kind === 'save') setSavedProvider(provider.id);
      }
    } finally {
      setActiveAction(null);
    }
  };

  return (
    <SettingsGroup
      title="API keys"
      note="Manage provider keys for this self-hosted installation."
      labelledBy="general-oss-keys-heading"
    >
      {PROVIDERS.map((provider) => {
        const field = status?.[provider.id] ?? UNCONFIGURED_FIELD;
        const draft = drafts[provider.id];
        const isRevealed = revealed[provider.id];
        const inputId = `oss-provider-key-${provider.id}`;
        const canSave = draft.trim().length > 0 && !busyAny;
        const savingThis = activeAction?.provider === provider.id && activeAction.kind === 'save';
        const removingThis = activeAction?.provider === provider.id && activeAction.kind === 'remove';

        return (
          <SettingsRow
            key={provider.id}
            title={provider.title}
            description={provider.description}
            hint={formatSourceHint(field)}
            control={(
              <>
                {savedProvider === provider.id && (
                  <span role="status">
                    <SettingsStatus label="Saved" tone="success" icon={CheckGlyph} />
                  </span>
                )}
                {dictationProvider === provider.id && (
                  <SettingsStatus
                    label={status?.dictationSyncing ? 'Applying for dictation' : 'Used for dictation'}
                    tone={status?.dictationSyncing ? 'attention' : 'neutral'}
                  />
                )}
                <SettingsStatus
                  label={formatStatusLabel(field)}
                  tone={field.configured ? 'success' : 'neutral'}
                />
              </>
            )}
          >
            <div className="flex flex-wrap items-center gap-1.5">
              <div className="flex min-w-0 flex-[1_1_12rem] items-center gap-1.5">
                <label className="sr-only" htmlFor={inputId}>{`${provider.title} API key`}</label>
                <SettingsInput
                  id={inputId}
                  type={isRevealed ? 'text' : 'password'}
                  value={draft}
                  onChange={(next) => {
                    setDrafts((prev) => ({ ...prev, [provider.id]: next }));
                    if (savedProvider === provider.id) setSavedProvider(null);
                  }}
                  placeholder={field.configured ? provider.configuredPlaceholder : provider.unconfiguredPlaceholder}
                  autoComplete="off"
                  mono
                  disabled={busyAny}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && canSave) {
                      event.preventDefault();
                      void runAction(provider, 'save', draft.trim());
                    }
                  }}
                />
                <IconAction
                  label={isRevealed ? `Hide ${provider.title} API key` : `Show ${provider.title} API key`}
                  icon={isRevealed ? EyeClosedGlyph : EyeOpenGlyph}
                  disabled={busyAny}
                  onClick={() => setRevealed((prev) => ({ ...prev, [provider.id]: !prev[provider.id] }))}
                  className="border border-border bg-card"
                />
              </div>
              <SettingsButton
                label="Save"
                ariaLabel={`Save ${provider.title} API key`}
                variant="primary"
                disabled={!canSave}
                busy={savingThis}
                busyLabel="Saving..."
                onClick={() => void runAction(provider, 'save', draft.trim())}
              />
              {field.configured && (
                <SettingsButton
                  label="Remove"
                  ariaLabel={`Remove ${provider.title} API key`}
                  variant="danger"
                  disabled={busyAny}
                  busy={removingThis}
                  busyLabel="Removing..."
                  onClick={() => setConfirmRemove(provider.id)}
                />
              )}
            </div>
          </SettingsRow>
        );
      })}
      <OssRemoveKeyDialog
        provider={confirmRemove}
        otherKeyConfigured={confirmRemove === 'gemini' ? Boolean(status?.openrouter.configured) : Boolean(status?.gemini.configured)}
        onCancel={() => setConfirmRemove(null)}
        onConfirm={(id) => {
          setConfirmRemove(null);
          const provider = PROVIDERS.find((candidate) => candidate.id === id);
          if (provider) void runAction(provider, 'remove', null);
        }}
      />
      {visibleError && (
        <SettingsError
          message={visibleError}
          {...(!status ? { action: { label: 'Try again', onClick: () => void refresh() } } : {})}
          onDismiss={() => setDismissedError(visibleError)}
        />
      )}
    </SettingsGroup>
  );
}
