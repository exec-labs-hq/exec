import { Icon } from '@astryxdesign/core/Icon';
import { useId, useState, type FocusEvent } from 'react';

import { ErrorNotice } from '../../../components/ErrorNotice.js';
import { IconAction } from '../../../components/IconAction.js';
import {
  CheckGlyph,
  ChevronDownGlyph,
  ChevronRightGlyph,
  EyeClosedGlyph,
  EyeOpenGlyph,
  LockGlyph,
} from '../../../components/icons/index.js';
import type { OssProviderFieldStatus, OssProviderId } from '../../../platform/oss/oss-providers.js';
import { SettingsStatus, type SettingsStatusTone } from '../../settings/public.js';
import type { OnboardingOssKeysState } from '../runtime/useOnboardingOssKeys.js';

const inputField =
  'h-7 min-w-0 flex-1 rounded-sm border border-border bg-background px-2.5 font-mono type-caption text-foreground outline-none '
  + 'transition-colors duration-(--duration-fast) placeholder:font-sans placeholder:text-muted-foreground '
  + 'hover:border-border-strong focus:border-border-strong focus-visible:ring-2 focus-visible:ring-ring/20 disabled:opacity-50';

function providerBadge(
  field: OssProviderFieldStatus | undefined,
  draft: string,
): { label: string; tone: SettingsStatusTone; hasCheck: boolean } {
  if (draft.trim() !== '') {
    return { label: 'Ready to save', tone: 'attention', hasCheck: false };
  }
  if (field?.configured) {
    const label = field.maskedHint ? `Configured - ${field.maskedHint}` : 'Configured';
    return { label, tone: 'success', hasCheck: true };
  }
  return { label: 'Optional', tone: 'neutral', hasCheck: false };
}

interface ProviderKeyRowProps {
  idPrefix: string;
  provider: OssProviderId;
  title: string;
  caption: string;
  placeholder: string;
  value: string;
  shown: boolean;
  disabled: boolean;
  field: OssProviderFieldStatus | undefined;
  showStatus?: boolean;
  onChange: (value: string) => void;
  onToggleShown: () => void;
  onFocusProvider: (provider: OssProviderId | null) => void;
}

function ProviderKeyRow({
  idPrefix,
  provider,
  title,
  caption,
  placeholder,
  value,
  shown,
  disabled,
  field,
  showStatus = true,
  onChange,
  onToggleShown,
  onFocusProvider,
}: ProviderKeyRowProps): React.JSX.Element {
  const inputId = `${idPrefix}-${provider}`;
  const descId = `${idPrefix}-${provider}-desc`;
  const badge = providerBadge(field, value);
  const handleBlur = (event: FocusEvent<HTMLDivElement>): void => {
    const nextTarget = event.relatedTarget as Node | null;
    if (!event.currentTarget.contains(nextTarget)) {
      onFocusProvider(null);
    }
  };

  return (
    <div
      className="flex flex-col gap-2 px-3.5 py-3"
      onFocusCapture={() => onFocusProvider(provider)}
      onBlurCapture={handleBlur}
    >
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={inputId} className="min-w-0 truncate type-caption font-medium text-foreground">
          {title}
        </label>
        {showStatus && (
          <SettingsStatus label={badge.label} tone={badge.tone} icon={badge.hasCheck ? CheckGlyph : undefined} />
        )}
      </div>
      <p id={descId} className="type-hint normal-case tracking-normal text-muted-foreground">
        {caption}
      </p>
      <div className="flex items-center gap-1.5">
        <input
          id={inputId}
          aria-describedby={descId}
          type={shown ? 'text' : 'password'}
          autoComplete="off"
          spellCheck={false}
          maxLength={512}
          disabled={disabled}
          value={value}
          placeholder={placeholder}
          onChange={(event) => onChange(event.target.value)}
          className={inputField}
        />
        <IconAction
          size="default"
          icon={shown ? EyeClosedGlyph : EyeOpenGlyph}
          label={shown ? `Hide ${title}` : `Show ${title}`}
          disabled={disabled}
          onClick={onToggleShown}
          className="border border-border bg-background"
        />
      </div>
    </div>
  );
}

/** Optional provider keys, starting with the one that enables the most features. */
export function OssKeysStepBody({ ossKeys, expandGemini }: {
  ossKeys: OnboardingOssKeysState;
  expandGemini: boolean;
}): React.JSX.Element {
  const id = useId();
  const geminiPanel = `${id}-gemini-panel`;
  const geminiField = ossKeys.status?.gemini;
  const openrouterField = ossKeys.status?.openrouter;
  const geminiStatus = providerBadge(geminiField, ossKeys.geminiDraft);
  const [geminiOpen, setGeminiOpen] = useState(expandGemini || Boolean(ossKeys.geminiDraft.trim()));

  return (
    <div className="flex flex-col gap-3">
      <div className="overflow-hidden rounded-card border border-border bg-card">
        <ProviderKeyRow
          idPrefix={id}
          provider="openrouter"
          title="OpenRouter API key"
          caption="Enables dictation, Memory, and Studio AI."
          placeholder={openrouterField?.configured ? 'Enter a new key to replace current key' : 'sk-or-v1-...'}
          value={ossKeys.openrouterDraft}
          shown={ossKeys.showOpenrouter}
          disabled={ossKeys.saving}
          field={openrouterField}
          onChange={ossKeys.setOpenrouterDraft}
          onToggleShown={ossKeys.toggleShowOpenrouter}
          onFocusProvider={ossKeys.setFocusedProvider}
        />
      </div>
      <div className="rounded-card border border-border bg-card">
        <button
          type="button"
          aria-expanded={geminiOpen}
          aria-controls={geminiPanel}
          disabled={ossKeys.saving}
          onClick={() => {
            setGeminiOpen(!geminiOpen);
            if (geminiOpen && ossKeys.showGemini) ossKeys.toggleShowGemini();
          }}
          className="interactive-surface flex min-h-10 w-full items-center gap-2 rounded-card px-3.5 py-2.5 text-left type-caption font-medium text-foreground outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:opacity-50"
        >
          <span className="flex shrink-0 text-muted-foreground">
            <Icon icon={geminiOpen ? ChevronDownGlyph : ChevronRightGlyph} size="xsm" color="inherit" />
          </span>
          <span className="min-w-0 flex-1">{geminiField?.configured ? 'Gemini for live voice' : 'Add Gemini for live voice'}</span>
          <SettingsStatus
            label={geminiStatus.label}
            tone={geminiStatus.tone}
            icon={geminiStatus.hasCheck ? CheckGlyph : undefined}
          />
        </button>
        <div id={geminiPanel} hidden={!geminiOpen} className="border-t border-border">
          <ProviderKeyRow
            idPrefix={id}
            provider="gemini"
            title="Google Gemini API key"
            caption="Enables live voice calls and voice previews. Dictation streams while you speak."
            placeholder={geminiField?.configured ? 'Enter a new key to replace current key' : 'AIza...'}
            value={ossKeys.geminiDraft}
            shown={ossKeys.showGemini}
            disabled={ossKeys.saving}
            field={geminiField}
            showStatus={false}
            onChange={ossKeys.setGeminiDraft}
            onToggleShown={ossKeys.toggleShowGemini}
            onFocusProvider={ossKeys.setFocusedProvider}
          />
        </div>
      </div>
      {ossKeys.saveError && <ErrorNotice title="API keys" description={ossKeys.saveError} />}
      <p className="flex items-start gap-2 type-hint normal-case tracking-normal text-muted-foreground">
        <span className="mt-0.5 flex shrink-0">
          <Icon icon={LockGlyph} size="xsm" color="inherit" />
        </span>
        <span>Keys are saved on this Mac. Change them anytime in Settings &gt; General.</span>
      </p>
    </div>
  );
}
