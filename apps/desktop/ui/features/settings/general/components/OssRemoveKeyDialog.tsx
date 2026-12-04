import { AlertDialog } from '@astryxdesign/core/AlertDialog';

import type { OssProviderId } from '../../../../platform/oss/oss-providers.js';

const AFFECTED_FEATURES: Record<OssProviderId, string> = {
  gemini: 'Live voice calls and voice previews will stop.',
  openrouter: 'Memory curation and Studio generation will stop.',
};

function removalDescription(provider: OssProviderId, otherKeyConfigured: boolean): string {
  const dictation = !otherKeyConfigured
    ? 'Dictation will also stop.'
    : provider === 'gemini'
      ? 'Dictation will use OpenRouter when you release the dictation shortcut.'
      : 'Dictation will continue using Gemini.';
  return `${AFFECTED_FEATURES[provider]} ${dictation}`;
}

/** Blocking confirmation before a saved provider key is removed. Cancel is the safe default. */
export function OssRemoveKeyDialog({
  provider,
  otherKeyConfigured,
  onCancel,
  onConfirm,
}: {
  provider: OssProviderId | null;
  otherKeyConfigured: boolean;
  onCancel: () => void;
  onConfirm: (provider: OssProviderId) => void;
}): React.JSX.Element {
  const keyName = provider === 'openrouter' ? 'OpenRouter' : 'Gemini';
  return (
    <AlertDialog
      isOpen={provider !== null}
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
      title={`Remove your ${keyName} API key?`}
      description={removalDescription(provider ?? 'gemini', otherKeyConfigured)}
      actionLabel="Remove key"
      cancelLabel="Keep key"
      actionVariant="destructive"
      onAction={() => {
        if (provider !== null) onConfirm(provider);
      }}
    />
  );
}
