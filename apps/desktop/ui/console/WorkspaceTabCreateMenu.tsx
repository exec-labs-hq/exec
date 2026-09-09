/**
 * The workspace `+` menu.
 *
 * Design PRD: `planning/design-prd/2026-09-07-chat-and-terminal-agents.md`.
 *
 * Three rules shape this menu:
 *
 * 1. **Every creation action creates something.** An earlier design opened a
 *    blank "choose an agent" tab while the same agents sat three rows below it
 *    in this very menu. `New chat` now commits to the last agent used, and the
 *    named rows exist for choosing a different one.
 * 2. **Only what can be started now.** Agents are drawn from readiness, not from
 *    a registry, so the menu cannot lead to a failure that was predictable
 *    before the click. Unavailable agents live in Settings, where they can be
 *    repaired.
 * 3. **No search.** A bounded list of installed tools is not a search problem.
 *    Settings is filterable because custom agents make it unbounded; this is
 *    not.
 */
import { DocumentGlyph, PlanGlyph, ToolGlyph } from '../shared/icons.js';
import { HarnessIcon } from './HarnessIcon.js';
import { useReadyHarnesses } from './harness-inventory.js';
import { readLastChatAgent, rememberLastChatAgent } from './last-chat-agent.js';
import { launchableTerminalAgents, useTerminalAgentCatalog } from './terminal-agent-catalog.js';
import {
  WorkspaceMenuDivider,
  WorkspaceMenuRow,
  WorkspacePopoverMenu,
} from './WorkspacePopoverMenu.js';

const MENU_WIDTH = 248;

/**
 * Agents scroll, the actions around them do not.
 *
 * A long list must not push `Manage agents` out of reach, and it must not turn
 * the popover into a second navigation surface.
 */
const AGENT_LIST_MAX_HEIGHT = 220;

export interface WorkspaceTabCreateMenuTarget {
  x: number;
  y: number;
}

function SectionLabel({ children }: { children: string }): React.JSX.Element {
  // Sentence case, not uppercase tracking. A 248px popover cannot afford
  // shouted headers, and these are labels rather than destinations.
  return (
    <p className="px-2 pb-0.5 pt-1.5 type-hint normal-case tracking-normal text-muted-foreground">
      {children}
    </p>
  );
}

function AgentRow({
  icon,
  label,
  onSelect,
}: {
  icon: string;
  label: string;
  onSelect: () => void;
}): React.JSX.Element {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onSelect}
      className="flex h-8 w-full items-center gap-2 rounded-sm px-2 text-left type-caption text-foreground outline-none transition-colors duration-(--duration-fast) hover:bg-muted focus-visible:bg-muted"
    >
      <HarnessIcon harnessId={icon} label="" />
      <span className="min-w-0 flex-1 truncate">{label}</span>
    </button>
  );
}

function QuietRow({ children }: { children: string }): React.JSX.Element {
  return (
    <p className="px-2 py-1.5 type-hint normal-case tracking-normal text-muted-foreground">
      {children}
    </p>
  );
}

export function WorkspaceTabCreateMenu({
  target,
  trigger,
  onDismiss,
  onNewTerminal,
  onNewMarkdown,
  onNewPlan,
  onNewHarnessChat,
  onNewTerminalAgent,
  onManageAgents,
  canUseTerminals = true,
}: {
  target: WorkspaceTabCreateMenuTarget | null;
  trigger: () => HTMLElement | null;
  onDismiss: () => void;
  onNewTerminal: () => void;
  onNewMarkdown: () => void;
  onNewPlan: () => void;
  onNewHarnessChat: (harnessId: string, modelId: string | null) => void;
  onNewTerminalAgent: (agentId: string, agentName: string, icon: string) => void;
  onManageAgents: () => void;
  /**
   * False when the active thread is not a repository.
   *
   * Native requires a validated repository worktree for any PTY, so offering a
   * terminal here would guarantee a failure. The menu says why instead.
   */
  canUseTerminals?: boolean;
}): React.JSX.Element | null {
  const { items: chatAgents, status: chatStatus } = useReadyHarnesses();
  const { items: allTerminalAgents, status: terminalStatus } = useTerminalAgentCatalog();
  const terminalAgents = canUseTerminals ? launchableTerminalAgents(allTerminalAgents) : [];

  if (!target) return null;

  const invoke = (action: () => void): void => {
    action();
    onDismiss();
  };

  const startChat = (harnessId: string, models: { id: string; isDefault?: boolean }[]): void => {
    const modelId = models.find((model) => model.isDefault)?.id ?? null;
    rememberLastChatAgent(harnessId, modelId);
    invoke(() => onNewHarnessChat(harnessId, modelId));
  };

  const loading = chatStatus === 'loading' || terminalStatus === 'loading';
  const nothingReady = !loading && chatAgents.length === 0 && terminalAgents.length === 0;

  return (
    <WorkspacePopoverMenu
      target={target}
      width={MENU_WIDTH}
      ariaLabel="New workspace tab"
      trigger={trigger}
      onDismiss={onDismiss}
    >
      {/* First run: there is nothing to start, so the only honest first action
          is the one that fixes that. */}
      {nothingReady ? (
        <WorkspaceMenuRow
          label="Set up a coding agent"
          icon={ToolGlyph}
          onClick={() => invoke(onManageAgents)}
        />
      ) : (
        <WorkspaceMenuRow
          label="New chat"
          icon={ToolGlyph}
          onClick={() => {
            // The remembered agent is a hint, never an authority: a tool can be
            // uninstalled between sessions, so it only counts if it is ready
            // right now. Otherwise fall back to the first ready agent.
            const remembered = readLastChatAgent();
            const preferred =
              chatAgents.find((agent) => agent.harnessId === remembered?.harnessId) ?? chatAgents[0];
            if (preferred) startChat(preferred.harnessId, preferred.models);
            else invoke(onManageAgents);
          }}
        />
      )}
      {canUseTerminals ? (
        <WorkspaceMenuRow label="New terminal" icon={ToolGlyph} onClick={() => invoke(onNewTerminal)} />
      ) : null}
      <WorkspaceMenuRow label="New markdown" icon={DocumentGlyph} onClick={() => invoke(onNewMarkdown)} />
      <WorkspaceMenuRow label="New plan" icon={PlanGlyph} onClick={() => invoke(onNewPlan)} />

      <WorkspaceMenuDivider />

      <div className="overflow-y-auto" style={{ maxHeight: AGENT_LIST_MAX_HEIGHT }}>
        <SectionLabel>Managed agents</SectionLabel>
        {loading && chatAgents.length === 0 ? (
          <QuietRow>Loading agents...</QuietRow>
        ) : chatAgents.length === 0 ? (
          <QuietRow>No ready managed agents</QuietRow>
        ) : (
          chatAgents.map((agent) => (
            <AgentRow
              key={agent.harnessId}
              icon={agent.harnessId}
              label={agent.displayName}
              onSelect={() => startChat(agent.harnessId, agent.models)}
            />
          ))
        )}

        <SectionLabel>Terminal agents</SectionLabel>
        {!canUseTerminals ? (
          <QuietRow>Open a repository to use terminals.</QuietRow>
        ) : loading && terminalAgents.length === 0 ? (
          <QuietRow>Loading agents...</QuietRow>
        ) : terminalAgents.length === 0 ? (
          <QuietRow>No ready terminal agents</QuietRow>
        ) : (
          terminalAgents.map((agent) => (
            <AgentRow
              key={agent.id}
              icon={agent.icon}
              label={agent.displayName}
              onSelect={() =>
                invoke(() => onNewTerminalAgent(agent.id, agent.displayName, agent.icon))
              }
            />
          ))
        )}
      </div>

      <WorkspaceMenuDivider />
      <WorkspaceMenuRow label="Manage agents" icon={ToolGlyph} onClick={() => invoke(onManageAgents)} />
    </WorkspacePopoverMenu>
  );
}
