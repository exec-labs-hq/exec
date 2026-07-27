/**
 * TerminalView renders a center workspace view attached to an existing terminal
 * session. It does not create a second shell; the session id is shared with the
 * right-panel terminal strip.
 */
import { Icon } from '@astryxdesign/core/Icon';
import { CollapseComposerGlyph } from '../../shared/icons.js';
import { TerminalPane } from './TerminalPane.js';
import { centerTerminalBottomGutter } from './terminal-layout.js';

interface TerminalViewProps {
  sessionId: string;
  title: string;
  threadId: string;
  cwd: string;
  bottomInset: number;
  onMinimize: () => void;
}


export function TerminalView({ sessionId, title, threadId, cwd, bottomInset, onMinimize }: TerminalViewProps): React.JSX.Element {
  const bottomGutter = centerTerminalBottomGutter(bottomInset);
  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <div className="flex h-8 shrink-0 items-center gap-2 border-b border-border px-3 text-[11px] text-muted-foreground">
        <span className="rounded-sm bg-muted px-1.5 py-0.5 font-mono text-[10.5px] lowercase text-foreground">{title.toLowerCase()}</span>
        <span className="min-w-0 flex-1 truncate font-mono text-[10.5px] text-muted-foreground">{cwd}</span>
        <button
          type="button"
          aria-label="Minimize terminal to right panel"
          title="Minimize to right panel"
          onClick={onMinimize}
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground outline-none transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground focus-visible:bg-muted focus-visible:text-foreground"
        >
          <Icon icon={CollapseComposerGlyph} size="xsm" color="inherit" />
        </button>
      </div>
      {/* Keep the bottom clearance inside xterm so FitAddon fits rows above the
          docked composer and the prompt never lands under the overlay. */}
      <div className="min-h-0 flex-1">
        <TerminalPane sessionId={sessionId} threadId={threadId} active bottomGutter={bottomGutter} />
      </div>
    </div>
  );
}
