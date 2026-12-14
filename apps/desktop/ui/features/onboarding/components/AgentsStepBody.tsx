import { Icon } from '@astryxdesign/core/Icon';

import { ErrorNotice } from '../../../components/ErrorNotice.js';
import { CheckGlyph, InfoGlyph } from '../../../components/icons/index.js';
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

function AgentRequirementNote({ satisfied }: { satisfied: boolean }): React.JSX.Element {
  if (satisfied) {
    return (
      <p className="flex items-start gap-2 type-hint normal-case tracking-normal text-muted-foreground">
        <span className="mt-0.5 flex shrink-0 text-success">
          <Icon icon={CheckGlyph} size="xsm" color="inherit" />
        </span>
        <span>One working agent is ready. You can set up the others anytime in Settings &gt; Agents.</span>
      </p>
    );
  }
  return (
    <div
      role="note"
      className="flex items-start gap-2.5 rounded-card border border-border bg-muted/40 px-3 py-2.5"
    >
      <span className="mt-0.5 flex shrink-0 text-muted-foreground">
        <Icon icon={InfoGlyph} size="xsm" color="inherit" />
      </span>
      <p className="type-hint normal-case tracking-normal text-muted-foreground">
        <span className="font-medium text-foreground">Configure at least one coding agent to continue.</span>{' '}
        Install, sign in, and test one above. You can add others anytime in Settings &gt; Agents.
      </p>
    </div>
  );
}

/** The few agents setup offers, each walked from install to a live reply. At least one working agent is required. */
export function AgentsStepBody({ setup }: { setup: AgentSetup }): React.JSX.Element {
  if (!setup.loaded) return <p role="status" className="type-caption text-muted-foreground">Looking for coding agents...</p>;
  if (setup.rows.length === 0) {
    const message = setup.loadFailed
      ? 'Coding agents will appear here once checked.'
      : setup.satisfied
        ? 'A coding agent is already ready to use.'
        : 'Exec found no coding agents to set up here.';
    return (
      <div className="flex flex-col gap-3">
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
        {!setup.satisfied && <AgentRequirementNote satisfied={false} />}
      </div>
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
      <AgentRequirementNote satisfied={setup.satisfied} />
    </div>
  );
}
