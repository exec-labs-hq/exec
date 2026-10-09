import { useEffect, useRef, useState, type JSX } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { CheckGlyph, CopyGlyph, ForkGlyph } from '../../../../components/icons/index.js';
import type { TerminalPromptAgent } from '../../../terminal/public.js';
import { AssistantMessageForkMenu } from './AssistantMessageForkMenu.js';

interface AssistantMessageFooterProps {
  content: string;
  /** Unix seconds from the persisted conversation item. */
  createdAt: number;
  durationSeconds?: number | null;
  bottomInset?: number;
  onForkToManaged?: (harnessId: string, displayName: string) => void;
  onForkToTerminal?: (agent: TerminalPromptAgent) => void;
}

function formatDuration(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const mins = Math.floor(seconds / 60);
  const remainingSecs = seconds % 60;
  return `${mins}m ${remainingSecs}s`;
}

function formatTimestamp(timestampSeconds: number): string {
  try {
    return new Intl.DateTimeFormat(undefined, {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    }).format(new Date(timestampSeconds * 1000));
  } catch {
    return '';
  }
}

/**
 * Action footer rendered at the end of a completed assistant message turn.
 * Houses the turn duration, timestamp, copy button, and inline agent selector fork menu.
 */
export function AssistantMessageFooter({
  content,
  createdAt,
  durationSeconds,
  bottomInset = 0,
  onForkToManaged,
  onForkToTerminal,
}: AssistantMessageFooterProps): JSX.Element {
  const [copied, setCopied] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const copyTimerRef = useRef<number | null>(null);
  const forkButtonRef = useRef<HTMLButtonElement>(null);

  // Clear the copy-feedback timer on unmount
  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  const handleCopy = async (): Promise<void> => {
    if (!content || typeof navigator === 'undefined' || !navigator.clipboard?.writeText) return;
    try {
      await navigator.clipboard.writeText(content);
      setCopied(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => {
        setCopied(false);
        copyTimerRef.current = null;
      }, 2000);
    } catch {
      // Ignore clipboard write failures gracefully
    }
  };

  const handleToggleClick = (): void => {
    setMenuOpen((open) => !open);
  };

  const handleButtonKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>): void => {
    if (event.key === 'ArrowDown' || event.key === 'Enter') {
      event.preventDefault();
      setMenuOpen(true);
    }
  };

  const timeLabel = formatTimestamp(createdAt);
  const durationLabel =
    durationSeconds !== null && durationSeconds !== undefined && durationSeconds >= 0
      ? formatDuration(durationSeconds)
      : null;
  const timingDisplay = durationLabel && timeLabel ? `${durationLabel} · ${timeLabel}` : timeLabel || durationLabel;

  return (
    <div className="mt-1 flex items-center gap-2 select-none py-0.5">
      <span className="type-micro text-muted-foreground tracking-normal">
        {timingDisplay}
      </span>
      <div className="flex items-center gap-0.5">
        <button
          type="button"
          aria-label={copied ? 'Copied' : 'Copy message'}
          title={copied ? 'Copied' : 'Copy message'}
          onClick={() => { void handleCopy(); }}
          className="flex h-6 w-6 items-center justify-center rounded-sm text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground focus-visible:bg-muted focus-visible:text-foreground outline-none"
        >
          <Icon icon={copied ? CheckGlyph : CopyGlyph} size="xsm" color="inherit" />
        </button>

        <button
          ref={forkButtonRef}
          type="button"
          aria-label="Continue with agent"
          title="Continue with agent"
          aria-expanded={menuOpen}
          aria-haspopup="menu"
          onClick={handleToggleClick}
          onKeyDown={handleButtonKeyDown}
          className={`flex h-6 w-6 items-center justify-center rounded-sm transition-colors duration-(--duration-fast) outline-none ${
            menuOpen
              ? 'bg-muted text-foreground'
              : 'text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:bg-muted focus-visible:text-foreground'
          }`}
        >
          <Icon icon={ForkGlyph} size="xsm" color="inherit" />
        </button>

        {menuOpen && onForkToManaged && onForkToTerminal && (
          <AssistantMessageForkMenu
            anchorRef={forkButtonRef}
            bottomInset={bottomInset}
            onSelectManaged={onForkToManaged}
            onSelectTerminal={onForkToTerminal}
            onClose={() => setMenuOpen(false)}
          />
        )}
      </div>
    </div>
  );
}
