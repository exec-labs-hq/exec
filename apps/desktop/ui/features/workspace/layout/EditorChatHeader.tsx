import type { RefObject } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { BotAvatar } from '../../../components/BotAvatar.js';
import { IconAction } from '../../../components/IconAction.js';
import { ExecBrandIcon } from '../../../components/brand/ExecBrandIcon.js';
import { BackGlyph, LinkGlyph, XGlyph } from '../../../components/icons/index.js';
import type { EditorChatDock } from './WorkspaceComposerDock.js';

export function EditorChatHeader({ editorChat, titleId, close }: {
  editorChat: EditorChatDock;
  titleId: string;
  close: () => void;
}): React.JSX.Element {
  const { bot } = editorChat;
  return (
    <header className="flex h-11 min-w-0 shrink-0 items-center gap-2 border-b border-border px-3">
      {bot ? <BotAvatar preset={bot.appearance} size="sm" /> : <ExecBrandIcon size={22} />}
      <h2 id={titleId} className={`type-button text-foreground ${bot ? 'min-w-0 truncate' : 'shrink-0'}`}
        aria-label={bot ? `Sending this message to ${bot.name}` : undefined} title={bot?.name}>
        {bot?.name ?? 'Editor chat'}
      </h2>
      <div className={`ml-auto flex items-center gap-1.5 ${bot ? 'shrink-0' : 'min-w-0'}`}>
        {bot && (
          <button
            type="button"
            onClick={bot.onReturn}
            className="flex h-7 shrink-0 items-center gap-1.5 rounded-sm px-2 type-caption text-muted-foreground transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Icon icon={BackGlyph} size="xsm" color="inherit" />
            Back to bot
          </button>
        )}
        {editorChat.synchronize && (
          <button
            type="button"
            onClick={editorChat.synchronize}
            title={editorChat.title}
            className="flex h-7 min-w-0 items-center gap-1.5 rounded-sm px-2 type-caption text-muted-foreground transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className={editorChat.synced ? 'flex shrink-0 items-center text-agent' : 'flex shrink-0 items-center'} aria-hidden="true">
              <Icon icon={LinkGlyph} size="xsm" color="inherit" />
            </span>
            <span className="truncate">{editorChat.synced ? 'Synced to' : 'Sync to'} {editorChat.title}</span>
          </button>
        )}
        <IconAction label="Dismiss editor chat" icon={XGlyph} onClick={close} hasTooltip={false} />
      </div>
    </header>
  );
}

export function EditorChatLauncher({ ref, bot, open, dialogId, onClick }: {
  ref: RefObject<HTMLButtonElement | null>;
  bot?: EditorChatDock['bot'];
  open: boolean;
  dialogId: string;
  onClick: () => void;
}): React.JSX.Element {
  return (
    <button
      ref={ref}
      type="button"
      aria-label={open ? 'Close editor chat' : 'Open editor chat'}
      aria-controls={dialogId}
      aria-expanded={open}
      aria-haspopup="dialog"
      onClick={onClick}
      className="absolute right-4 bottom-3 z-30 grid size-11 place-items-center rounded-card border border-border-strong bg-floating-panel text-foreground shadow-floating transition-colors duration-(--duration-fast) interactive-surface hover:bg-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      {bot ? <BotAvatar preset={bot.appearance} size="lg" />
        : open ? <Icon icon={XGlyph} size="xsm" color="inherit" /> : <ExecBrandIcon size={34} />}
    </button>
  );
}
