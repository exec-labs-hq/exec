import { useCallback, useMemo, useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';

import { removeTerminalAgent, type TerminalAgentCatalogItem } from '../../../../platform/tauri/terminal/catalog.js';
import { HarnessIcon, agentStatusCopy } from '../../../agents/public.js';
import { revalidateTerminalAgents, useTerminalAgentCatalog } from '../../../terminal/public.js';
import { BackGlyph, ChevronRightGlyph } from '../../../../components/icons/index.js';
import { showErrorToast } from '../../../../components/toast.js';
import { SettingsButton, SettingsEmpty, SettingsGroup, SettingsStatus } from '../../primitives/public.js';
import { SettingsRowSkeleton } from '../../../../components/skeletons/index.js';
import { NEW_TERMINAL_AGENT_DRAFT } from '../model/terminal-agent.js';
import { CuratedTerminalAgentDetail } from './CuratedTerminalAgentDetail.js';
import { CustomTerminalAgentEditor } from './CustomTerminalAgentEditor.js';

export interface TerminalAgentSettingsProps {
  /** Shared filter text from the Agents page. */
  filter: string;
  /** The open Terminal agent, or null while the list is showing. */
  selectedId: string | null;
  onSelect: (agentId: string | null) => void;
}

function TerminalAgentBack({ onClick }: { onClick: () => void }): React.JSX.Element {
  return (
    <button
      type="button"
      aria-label="Back to terminal agents"
      onClick={onClick}
      className="mb-2 flex items-center gap-1 type-hint normal-case tracking-normal text-muted-foreground outline-none transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground focus-visible:text-foreground"
    >
      <Icon icon={BackGlyph} size="xsm" color="inherit" />
      Terminal agents
    </button>
  );
}

function TerminalAgentDetail({ agent, onSelect }: { agent: TerminalAgentCatalogItem; onSelect: (id: string | null) => void }): React.JSX.Element {
  const [editing, setEditing] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const closeEditor = useCallback(() => { setEditing(false); setConfirmRemove(false); }, []);
  const detailStatus = agentStatusCopy(agent.displayName, agent.readiness, agent.reason);
  if (editing && agent.source === 'custom') {
    return (
      <>
        <CustomTerminalAgentEditor
          title={agent.displayName}
          agentId={agent.id}
          initial={{
            label: agent.displayName,
            description: agent.description,
            program: agent.terminal.program ?? '',
            launchArgs: agent.terminal.launchArgs,
            probeArgs: agent.terminal.probeArgs,
            enabled: agent.enabled,
          }}
          onDone={closeEditor}
          onCancel={closeEditor}
          onRemove={() => setConfirmRemove(true)}
        />
        {confirmRemove && (
          <div className="mt-3 rounded-card border border-border p-3">
            <p className="type-caption text-foreground">{`Remove ${agent.displayName}?`}</p>
            <p className="mt-1 type-hint normal-case tracking-normal text-muted-foreground">Terminal tabs that are already open are not changed.</p>
            <div className="mt-2 flex items-center gap-1.5">
              <SettingsButton label="Cancel" variant="quiet" onClick={() => setConfirmRemove(false)} />
              <SettingsButton
                label="Remove agent"
                variant="danger"
                onClick={() => {
                  void removeTerminalAgent(agent.id)
                    .then(() => {
                      revalidateTerminalAgents();
                      closeEditor();
                      onSelect(null);
                    })
                    .catch(() => {
                      showErrorToast(`Couldn't remove ${agent.displayName}. Try again.`, `terminal-agent:remove:${agent.id}`);
                    });
                }}
              />
            </div>
          </div>
        )}
      </>
    );
  }
  return (
    <>
      <TerminalAgentBack onClick={() => onSelect(null)} />
      <div className="flex items-start gap-2.5 pb-3">
        <HarnessIcon harnessId={agent.icon} label="" />
        <div className="min-w-0 flex-1">
          <p className="truncate type-caption font-medium text-foreground">{agent.displayName}</p>
          <p className="type-hint normal-case tracking-normal text-muted-foreground">
            {detailStatus.sentence === '' ? (agent.version ? `Ready. Version ${agent.version}.` : 'Ready.') : detailStatus.sentence}
          </p>
          <p className="type-hint normal-case tracking-normal text-muted-foreground">Opens the vendor&apos;s native interactive interface.</p>
        </div>
      </div>
      {agent.source === 'custom' ? (
        <div className="flex items-center gap-1.5"><SettingsButton label="Edit" variant="primary" onClick={() => setEditing(true)} /></div>
      ) : <CuratedTerminalAgentDetail agent={agent} onChanged={() => undefined} />}
    </>
  );
}

/** Terminal agent list, detail, and custom editor used within Agents Settings. */
export function TerminalAgentSettings({ filter, selectedId, onSelect }: TerminalAgentSettingsProps): React.JSX.Element {
  const { items, status } = useTerminalAgentCatalog();
  const [adding, setAdding] = useState(false);
  const selected = useMemo(() => items.find((item) => item.id === selectedId) ?? null, [items, selectedId]);
  const visible = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    const matching = needle === '' ? items : items.filter((item) => item.displayName.toLowerCase().includes(needle));
    return [...matching].sort((left, right) => left.order - right.order);
  }, [filter, items]);
  const closeAdding = useCallback(() => setAdding(false), []);
  if (adding) {
    return <><TerminalAgentBack onClick={closeAdding} /><CustomTerminalAgentEditor title="Add terminal agent" initial={NEW_TERMINAL_AGENT_DRAFT} onDone={closeAdding} onCancel={closeAdding} /></>;
  }
  if (selected) return <TerminalAgentDetail agent={selected} onSelect={onSelect} />;
  return (
    <SettingsGroup title="Terminal agents" labelledBy="terminal-agents-heading" action={<SettingsButton label="Add terminal agent" onClick={() => setAdding(true)} />}>
      {status === 'loading' && visible.length === 0 ? <SettingsRowSkeleton count={3} hasAvatar={true} /> : visible.length === 0 ? (
        <SettingsEmpty title="No terminal agents match." description="Install a supported coding CLI, or add your own." />
      ) : visible.map((item) => {
        const copy = agentStatusCopy(item.displayName, item.readiness, item.reason);
        return (
          <button
            key={item.id}
            type="button"
            onClick={() => onSelect(item.id)}
            aria-label={`${item.displayName}, Terminal agent, ${copy.label}`}
            className="group flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left outline-none transition-colors duration-(--duration-fast) interactive-surface "
          >
            <HarnessIcon harnessId={item.icon} label="" />
            <span className="min-w-0 flex-1">
              <span className="block truncate type-caption font-medium text-foreground">{item.displayName}</span>
              <span className="block truncate type-hint normal-case tracking-normal text-muted-foreground">{item.version ? `Version ${item.version}` : item.terminal.startsAs}</span>
            </span>
            <SettingsStatus label={copy.label} tone={item.readiness === 'ready' && item.enabled ? 'success' : 'neutral'} />
            <span aria-hidden="true" className="flex shrink-0 text-muted-foreground transition-[color,transform] duration-(--duration-fast) group-hover:translate-x-0.5 group-hover:text-foreground">
              <Icon icon={ChevronRightGlyph} size="xsm" color="inherit" />
            </span>
          </button>
        );
      })}
    </SettingsGroup>
  );
}
