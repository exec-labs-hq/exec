import { useCallback } from 'react';
import { ErrorNotice } from '../../../../components/ErrorNotice.js';
import { ComposerStatusPanel } from '../../../../components/ComposerStatusPanel.js';

interface ComposerStatusError {
  message: string;
  text: string;
  title?: string;
}

interface ComposerStatusSwitch {
  readonly harnessId: string | null;
  readonly modelId: string | null;
  readonly label: string;
}

interface ComposerStatusStripProps {
  armedSwitch: ComposerStatusSwitch | null;
  canKeepChatInPlace?: boolean;
  keepChatPending?: boolean;
  layout: 'home' | 'docked';
  onCancelSwitch?: () => void;
  onConfirmSwitch: (next: ComposerStatusSwitch) => void;
  onDismissError: () => void;
  onKeepThisChat: () => void;
  onRetry: (text: string) => void | Promise<void>;
  pendingSwitch: ComposerStatusSwitch | null;
  sendError: ComposerStatusError | null;
  offlineHostNotice?: string | null;
}

const stripAction =
  'flex h-6 shrink-0 items-center rounded-sm px-2 type-caption outline-none ' +
  'transition-[background,color,filter] duration-(--duration-fast) ' +
  'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-agent ' +
  'disabled:pointer-events-none disabled:opacity-50 ';

/** View-only recovery and conversation-switch status immediately above the composer. */
export function ComposerStatusStrip({
  armedSwitch,
  canKeepChatInPlace = false,
  keepChatPending = false,
  layout,
  onCancelSwitch,
  onConfirmSwitch,
  onDismissError,
  onKeepThisChat,
  onRetry,
  pendingSwitch,
  sendError,
  offlineHostNotice = null,
}: ComposerStatusStripProps) {
  const failedText = sendError?.text ?? '';
  const cancelSwitch = onCancelSwitch ?? onKeepThisChat;
  const retryFailedMessage = useCallback(() => onRetry(failedText), [onRetry, failedText]);
  return (
    <>
      {offlineHostNotice && (
        <ComposerStatusPanel layout={layout} role="status">
          <p className="min-w-0 flex-1 truncate type-caption text-muted-foreground">
            {offlineHostNotice}
          </p>
        </ComposerStatusPanel>
      )}
      {sendError && (
        <ErrorNotice
          title={sendError.title ?? "Couldn't send that message"}
          description={sendError.message}
          onDismiss={onDismissError}
          action={sendError.text.trim() ? {
            label: 'Try again',
            onClick: retryFailedMessage,
            failureMessage: "Your message wasn't sent. Try again when you're ready.",
          } : undefined}
        />
      )}
      {(pendingSwitch || armedSwitch) && (
        <ComposerStatusPanel
          layout={layout}
          role={pendingSwitch ? 'group' : 'status'}
          label={pendingSwitch ? 'Switch agent or model' : undefined}
        >
          {pendingSwitch ? (
            <>
              <p className="min-w-0 flex-1 truncate type-caption text-foreground">
                {canKeepChatInPlace
                  ? `Switch to ${pendingSwitch.label}?`
                  : `Start a new chat with ${pendingSwitch.label}?`}
              </p>
              <div className="flex shrink-0 items-center gap-1">
                {canKeepChatInPlace && (
                  <button
                    type="button"
                    disabled={keepChatPending}
                    onClick={cancelSwitch}
                    className={stripAction + 'text-muted-foreground interactive-surface hover:text-foreground'}
                  >
                    Cancel
                  </button>
                )}
                <button
                  type="button"
                  disabled={keepChatPending}
                  aria-busy={keepChatPending || undefined}
                  onClick={onKeepThisChat}
                  className={stripAction + (canKeepChatInPlace
                    ? 'border border-border-strong bg-card text-foreground interactive-surface hover:border-border-strong hover:brightness-110'
                    : 'text-muted-foreground interactive-surface hover:text-foreground')}
                >
                  Keep this chat
                </button>
                <button
                  type="button"
                  disabled={keepChatPending}
                  onClick={() => onConfirmSwitch(pendingSwitch)}
                  className={stripAction + 'border border-border-strong bg-muted text-foreground interactive-surface hover:border-border-strong hover:brightness-110'}
                >
                  New chat
                </button>
              </div>
            </>
          ) : armedSwitch && (
            <>
              <p className="min-w-0 flex-1 truncate type-caption text-muted-foreground">
                Next message starts a new chat with <span className="text-foreground">{armedSwitch.label}</span>.
              </p>
              <button type="button" onClick={cancelSwitch} className={stripAction + 'text-muted-foreground interactive-surface hover:text-foreground'}>
                Undo
              </button>
            </>
          )}
        </ComposerStatusPanel>
      )}
    </>
  );
}
