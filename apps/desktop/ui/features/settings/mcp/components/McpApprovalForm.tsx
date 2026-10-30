import { useState } from 'react';
import type { Workspace } from '../../../../entities/workspace/model/workspace.js';
import { MCP_TOOLSETS, type McpClientApproval } from '../../../../platform/tauri/mcp-clients.js';
import { SettingsButton, SettingsField, SettingsGroup, SettingsInput, SettingsRow } from '../../primitives/public.js';
import { McpDisclosure, McpSelect } from './McpControls.js';
import { canApproveMcpClient, emptyMcpApproval } from '../model/approval.js';
import { MCP_TOOL_LABELS } from '../model/presentation.js';


export function McpApprovalForm({ workspace, busy, onApprove }: {
  workspace: Workspace | null;
  busy: boolean;
  onApprove: (approval: McpClientApproval) => Promise<boolean>;
}): React.JSX.Element {
  const [approval, setApproval] = useState(emptyMcpApproval);
  const threads = workspace?.threads.filter((thread) => thread.state === 'active') ?? [];
  const update = (patch: Partial<McpClientApproval>): void => setApproval((current) => {
    const next = { ...current, ...patch };
    if (!next.allowWrite) next.allowExternal = false;
    if (!next.toolsets.includes('memory')) next.allowPersonalMemory = false;
    return next;
  });
  return (
    <SettingsGroup title="New connection">
      <SettingsField id="mcp-label" label="Connection name" hint="Choose a name you will recognize.">
        <SettingsInput id="mcp-label" value={approval.label} onChange={(label) => update({ label })} disabled={busy} placeholder="e.g. Cursor - website" />
      </SettingsField>
      <SettingsField id="mcp-checkout" label="Project folder" hint="Access is limited to this folder.">
        <McpSelect id="mcp-checkout" disabled={busy} value={approval.threadId} onChange={(value) => {
          const thread = threads.find((candidate) => candidate.id === value);
          update({ threadId: thread?.id ?? '', projectId: thread?.repositoryId ?? '' });
        }}>
          <option value="">Choose a project folder</option>
          {threads.map((thread) => <option key={thread.id} value={thread.id}>{thread.worktreePath} ({thread.branch})</option>)}
        </McpSelect>
      </SettingsField>
      {threads.length === 0 && <SettingsRow title="No project folders available" description="Start a chat in an Exec project, then refresh this page to choose its folder." />}
      <SettingsRow title="Tools" description="Choose the tools this app can use.">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {MCP_TOOLSETS.map((toolset) => <label key={toolset} className="flex items-start gap-2 type-caption">
            <input type="checkbox" className="mt-1 shrink-0" aria-label={MCP_TOOL_LABELS[toolset].label} disabled={busy} checked={approval.toolsets.includes(toolset)} onChange={(event) => update({ toolsets: event.target.checked
              ? [...approval.toolsets, toolset] : approval.toolsets.filter((value) => value !== toolset) })} /><span>{MCP_TOOL_LABELS[toolset].label}<span className="block type-hint normal-case tracking-normal text-muted-foreground">{MCP_TOOL_LABELS[toolset].description}</span></span>
          </label>)}
        </div>
      </SettingsRow>
      <SettingsRow title="Allow changes" description="Let the app edit data and start agents. Leave off for viewing only." control={
        <input aria-label="Allow changes" type="checkbox" checked={approval.allowWrite} disabled={busy} onChange={(event) => update({ allowWrite: event.target.checked })} />
      } />
      <McpDisclosure label="More options">
        {([
          ['allowExternal', 'Allow sending data and paid actions', 'Allow actions that send data or cost money. Requires Allow changes.'],
          ['allowPersonalMemory', 'Include personal notes', 'Share personal memory as well as project notes.'],
        ] as const).filter(([key]) => key !== 'allowPersonalMemory' || approval.toolsets.includes('memory')).map(([key, title, description]) => <SettingsRow key={key} title={title} description={description} control={
          <input aria-label={title} type="checkbox" checked={approval[key]} disabled={busy || (key === 'allowExternal' && !approval.allowWrite)} onChange={(event) => update({ [key]: event.target.checked })} />
        } />)}
        <SettingsField id="mcp-expiry" label="Access expires after">
          <McpSelect id="mcp-expiry" value={approval.expiresInDays} disabled={busy} onChange={(value) => update({ expiresInDays: Number(value) })}>
            {[1, 7, 30].map((days) => <option key={days} value={days}>{days} {days === 1 ? 'day' : 'days'}</option>)}
          </McpSelect>
        </SettingsField>
      </McpDisclosure>
      <SettingsRow title={`Access lasts ${approval.expiresInDays} ${approval.expiresInDays === 1 ? 'day' : 'days'}`} description={canApproveMcpClient(approval, threads)
        ? ['You can disconnect at any time.', approval.allowExternal && 'Sending data and paid actions allowed.', approval.allowPersonalMemory && 'Personal notes included.'].filter(Boolean).join(' ')
        : 'Choose a name (up to 80 characters), a folder and at least one tool.'} control={
        <SettingsButton label="Approve connection" variant="primary" busy={busy} disabled={!canApproveMcpClient(approval, threads)} onClick={() => {
          void onApprove(approval).then((created) => { if (created) setApproval(emptyMcpApproval()); });
        }} />
      } />
    </SettingsGroup>
  );
}
