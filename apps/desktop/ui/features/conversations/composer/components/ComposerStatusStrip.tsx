import { Banner } from '@astryxdesign/core/Banner';
import { Button } from '@astryxdesign/core/Button';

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
  layout: 'home' | 'docked';
  onConfirmSwitch: (next: ComposerStatusSwitch) => void;
  onContinueThisChat: () => void;
  onDismissError: () => void;
  onKeepThisChat: () => void;
  onRetry: (text: string) => void | Promise<void>;
  pendingSwitch: ComposerStatusSwitch | null;
  sendError: ComposerStatusError | null;
}

const stripAction =
  'flex h-6 shrink-0 items-center rounded-sm px-2 type-caption outline-none ' +
  'transition-[background,color,filter] duration-(--duration-fast) ' +
  'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-agent ';

/** View-only recovery and conversation-switch status immediately above the composer. */
export function ComposerStatusStrip({
  armedSwitch,
  layout,
  onConfirmSwitch,
  onContinueThisChat,
  onDismissError,
  onKeepThisChat,
  onRetry,
  pendingSwitch,
  sendError,
}: ComposerStatusStripProps) {
  return (
    <>
      {sendError && (
        <div className="mb-2 w-full min-w-0">
          <Banner
            status="error"
            title={sendError.title ?? "Couldn’t send that message"}
            description={sendError.message}
            container="card"
            isDismissable
            onDismiss={onDismissError}
            endContent={sendError.text.trim() ? (
              <Button
                label="Try again"
                variant="ghost"
                size="sm"
                onClick={() => void onRetry(sendError.text)}
              />
            ) : undefined}
          />
        </div>
      )}
      {(pendingSwitch || armedSwitch) && (
        <div
          className={
            '-mb-px flex self-stretch items-center gap-3 rounded-t-card '
            + 'border border-b-0 border-border-strong bg-card px-3 py-1.5 '
            + (layout === 'home' ? 'mx-4' : 'mx-3')
          }
          role={pendingSwitch ? 'group' : 'status'}
          aria-label={pendingSwitch ? 'Switch agent or model' : undefined}
          aria-live={pendingSwitch ? undefined : 'polite'}
        >
          {pendingSwitch ? (
            <>
              <p className="min-w-0 flex-1 truncate type-caption text-foreground">
                Start a new chat with {pendingSwitch.label}?
              </p>
              <div className="flex shrink-0 items-center gap-1">
                <button type="button" onClick={onContinueThisChat} className={stripAction + 'text-muted-foreground hover:bg-muted hover:text-foreground'}>
                  Continue this chat
                </button>
                <button
                  type="button"
                  onClick={() => onConfirmSwitch(pendingSwitch)}
                  className={stripAction + 'border border-border-strong bg-muted text-foreground hover:border-border-strong hover:brightness-110'}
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
              <button type="button" onClick={onKeepThisChat} className={stripAction + 'text-muted-foreground hover:bg-muted hover:text-foreground'}>
                Undo
              </button>
            </>
          )}
        </div>
      )}
    </>
  );
}
