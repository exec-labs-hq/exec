/** One user turn: collapsible activity group, persistent final answer, footer. */
import { useEffect, useMemo, useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { Markdown } from '@astryxdesign/core/Markdown';
import { ChevronRightGlyph, CodeGlyph, ToolGlyph } from '../../shared/icons.js';
import { openExternalUrl } from '../../shared/ipc.js';
import type { ExecutionTurn, TurnEntry } from './turn-reducer.js';
import { ToolRow } from './ToolRow.js';
import { UserMessage } from './UserMessage.js';

/** Render model-authored markdown without allowing in-webview link navigation. */
function AgentText({ text, streaming = false }: { text: string; streaming?: boolean }): React.JSX.Element {
  return (
    <Markdown
      density="compact"
      headingLevelStart={3}
      isStreaming={streaming}
      autolink="gfm"
      contentWidth="100%"
      className="py-2 text-[13.5px] leading-6 text-muted-foreground [word-break:break-word]"
      onLinkClick={(href, event) => {
        event.preventDefault();
        if (/^https?:\/\//i.test(href)) void openExternalUrl(href);
        return false;
      }}
    >
      {text}
    </Markdown>
  );
}

export function TurnGroup({ turn, latest }: { turn: ExecutionTurn; latest: boolean }): React.JSX.Element {
  const [open, setOpen] = useState(!turn.complete);
  useEffect(() => setOpen(!turn.complete), [turn.complete]);

  const { activity, answer } = useMemo(() => {
    const entries = turn.entries;
    if (!turn.complete) return { activity: entries, answer: null };
    const last = entries.at(-1);
    return last?.kind === 'agent'
      ? { activity: entries.slice(0, -1), answer: last }
      : { activity: entries, answer: null };
  }, [turn.complete, turn.entries]);
  const tools = turn.entries.filter((entry) => entry.kind === 'tool');
  const messages = turn.entries.filter((entry) => entry.kind === 'agent');
  const elapsed = Math.max(0, (turn.endedAt ?? Date.now()) - turn.startedAt);

  const renderEntry = (entry: TurnEntry) =>
    entry.kind === 'tool' ? (
      <ToolRow key={entry.id} tool={entry.tool} />
    ) : (
      <AgentText key={entry.id} text={entry.text} streaming={!turn.complete && latest} />
    );

  return (
    <article className="py-5 first:pt-1">
      {turn.user && <UserMessage text={turn.user} streaming={!turn.userFinal} anchorId={latest ? 'turn-log-insertion-anchor' : undefined} />}

      {(activity.length > 0 || !turn.complete) && (
        <div className="mt-5">
          <button
            type="button"
            onClick={() => setOpen((value) => !value)}
            className="flex items-center gap-2 text-[12.5px] text-muted-foreground hover:text-foreground"
            aria-expanded={open}
          >
            <span className={`transition-transform duration-(--duration-fast) ${open ? 'rotate-90' : ''}`}>
              <Icon icon={ChevronRightGlyph} size="xsm" color="secondary" />
            </span>
            <span>{tools.length} tool {tools.length === 1 ? 'call' : 'calls'}, {messages.length} {messages.length === 1 ? 'message' : 'messages'}</span>
            {tools.length > 0 && <Icon icon={ToolGlyph} size="xsm" color="secondary" />}
            {messages.length > 0 && <Icon icon={CodeGlyph} size="xsm" color="secondary" />}
            {!turn.complete && <span className="ml-1 text-act">working…</span>}
          </button>
          {open && <div className="mt-3 pl-6">{activity.map(renderEntry)}</div>}
        </div>
      )}

      {answer && <div className="mt-4 text-[14px] leading-6 text-foreground"><AgentText text={answer.text} /></div>}

      {turn.complete && (
        <footer className="mt-3 flex items-center gap-3 text-[10.5px] text-muted-foreground">
          <span>{elapsed < 1000 ? '<1s' : `${Math.round(elapsed / 1000)}s`}</span>
          <button type="button" onClick={() => void navigator.clipboard?.writeText(answer?.text ?? '')} className="hover:text-foreground">Copy</button>
          <button type="button" className="hover:text-foreground" aria-label="More turn actions">•••</button>
        </footer>
      )}
    </article>
  );
}
