import { Icon } from '@astryxdesign/core/Icon';

import { ErrorNotice } from '../../../components/ErrorNotice.js';
import { CheckGlyph } from '../../../components/icons/index.js';
import { HarnessIcon } from '../../agents/public.js';
import { formatLatency, type AgentRow } from '../model/agent-setup.js';
import type { AgentSetup } from '../runtime/useAgentSetup.js';

const button = 'h-6 shrink-0 rounded-sm px-2.5 type-hint normal-case tracking-normal transition-colors duration-(--duration-fast) '
  + 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50';
const quiet = `${button} border border-border text-foreground hover:bg-muted`;
const strong = `${button} bg-primary text-primary-foreground hover:opacity-90`;

const BUSY: Readonly<Record<string, string>> = {
  starting: 'Opening Terminal...',
  waiting: 'Installing in Terminal. This updates when it finishes.',
  signing: 'Opening sign-in...',
  testing: 'Sending a test request...',
};

function lineFor(row: AgentRow, setup: AgentSetup): string {
  const busy = setup.busy(row);
  const { message, check } = setup.entry(row.id);
  if (busy) return BUSY[busy]!;
  if (message) return message;
  if (row.phase === 'ready') {
    return check?.ok ? `Replied in ${formatLatency(check.latencyMs)}${check.modelUsed ? ` with ${check.modelUsed}` : ''}.` : 'Signed in and ready.';
  }
  return row.phase === 'install' ? 'Not installed' : 'Installed. Sign in, then test it.';
}

function Actions({ row, setup }: { row: AgentRow; setup: AgentSetup }): React.JSX.Element | null {
  const busyState = setup.busy(row);
  const busy = busyState !== null;
  if (row.phase === 'ready') {
    return <span className="flex shrink-0 items-center gap-1 type-hint normal-case tracking-normal text-success"><Icon icon={CheckGlyph} size="xsm" color="inherit" />Working</span>;
  }
  if (row.phase === 'install') {
    if (busyState === 'waiting') {
      return <button type="button" onClick={() => setup.cancelInstall(row.id)} className={quiet}>Cancel</button>;
    }
    return busy ? null : <button type="button" onClick={() => void setup.install(row.id)} className={strong}>Install</button>;
  }
  return (
    <span className="flex shrink-0 items-center gap-1.5">
      {row.signInTargetId && <button type="button" disabled={busy} onClick={() => void setup.signIn(row.id, row.signInTargetId!)} className={quiet}>Sign in</button>}
      <button type="button" disabled={busy} onClick={() => void setup.test(row.id)} className={strong}>Test it</button>
    </span>
  );
}

/** The few agents setup offers, each walked from install to a live reply. One working agent is enough to go on. */
export function AgentsStepBody({ setup }: { setup: AgentSetup }): React.JSX.Element {
  if (!setup.loaded) return <p role="status" className="type-caption text-muted-foreground">Looking for coding agents...</p>;
  if (setup.rows.length === 0) {
    const message = setup.loadFailed
      ? 'Coding agents will appear here once checked.'
      : setup.satisfied
        ? 'A coding agent is already ready to use.'
        : 'Exec found no coding agents to set up here.';
    return (
      <>
        {setup.loadFailed && (
          <ErrorNotice
            title="Couldn't check coding agents"
            description="Check your setup or try again."
            action={{ label: 'Try again', onClick: setup.refresh }}
          />
        )}
        <div className="flex min-h-12 items-center justify-between gap-3 rounded-card border border-border px-3 py-2">
          <p role="status" className="type-caption text-muted-foreground">{message}</p>
          {!setup.satisfied && <button type="button" onClick={() => void setup.refresh()} className={quiet}>Try again</button>}
        </div>
      </>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <ul className="divide-rows overflow-hidden rounded-card border border-border">
        {setup.rows.map((row) => (
          <li key={row.id} className="flex min-h-12 items-center gap-3 px-3 py-2">
            <HarnessIcon harnessId={row.id} label="" size="lg" />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="truncate type-caption font-medium text-foreground">{row.name}</span>
                {row.isDefault && <span className="rounded-pill border border-border px-1.5 type-micro text-muted-foreground">Default</span>}
              </div>
              <p aria-live="polite" className="type-hint normal-case tracking-normal tabular-nums text-muted-foreground">{lineFor(row, setup)}</p>
            </div>
            <Actions row={row} setup={setup} />
          </li>
        ))}
      </ul>
      <p className="type-hint normal-case tracking-normal text-muted-foreground">
        One working agent is enough for now. You can set up the others any time in Settings &gt; Agents.
      </p>
    </div>
  );
}
