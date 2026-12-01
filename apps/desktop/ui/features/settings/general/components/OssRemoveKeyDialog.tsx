import { AlertDialog } from '@astryxdesign/core/AlertDialog';

export type OssRemovableProvider = 'gemini' | 'openrouter';

const COPY: Readonly<Record<OssRemovableProvider, { title: string; description: string }>> = {
  gemini: {
    title: 'Remove your Gemini API key?',
    description: 'Live voice calls, dictation, and voice previews stop right away. Exec deletes the saved key from this Mac. You can add a key again anytime.',
  },
  openrouter: {
    title: 'Remove your OpenRouter API key?',
    description: 'Memory curation, session triage, and Studio generation stop right away. Exec deletes the saved key from this Mac. You can add a key again anytime.',
  },
};

/** Blocking confirmation before a saved provider key is removed. Cancel is the safe default. */
export function OssRemoveKeyDialog({
  provider,
  onCancel,
  onConfirm,
}: {
  provider: OssRemovableProvider | null;
  onCancel: () => void;
  onConfirm: (provider: OssRemovableProvider) => void;
}): React.JSX.Element {
  const copy = COPY[provider ?? 'gemini'];
  return (
    <AlertDialog
      isOpen={provider !== null}
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
      title={copy.title}
      description={copy.description}
      actionLabel="Remove key"
      cancelLabel="Keep key"
      actionVariant="destructive"
      onAction={() => {
        if (provider !== null) onConfirm(provider);
      }}
    />
  );
}
