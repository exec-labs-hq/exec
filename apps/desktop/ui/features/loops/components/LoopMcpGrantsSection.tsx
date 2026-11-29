import { useCallback, useEffect, useRef, useState } from 'react';

import { showErrorToast } from '../../../components/toast.js';
import type { LoopMcpGrant } from '../../../entities/ssh-host/public.js';
import type { UserMcpServer } from '../../../platform/tauri/user-mcp-servers.js';
import {
  listHostUserMcpServers,
  listLoopMcpGrants,
  revokeLoopMcpGrant,
  upsertLoopMcpGrant,
} from '../api/mcp-grants.js';
import type { LoopDraft } from '../model/loop-configuration.js';
import { Panel, PanelRow } from './LoopSurfaceCards.js';

export interface LoopMcpGrantsSectionProps {
  hostId: string;
  loopId?: string;
  draft: LoopDraft;
  disabled?: boolean;
  onUpdate: (patch: Partial<LoopDraft>) => void;
}

export function LoopMcpGrantsSection({
  hostId,
  loopId,
  draft,
  disabled = false,
  onUpdate,
}: LoopMcpGrantsSectionProps): React.JSX.Element | null {
  const [servers, setServers] = useState<UserMcpServer[]>([]);
  const [grants, setGrants] = useState<LoopMcpGrant[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const epochRef = useRef(0);

  const load = useCallback(async () => {
    const epoch = ++epochRef.current;
    try {
      const hostServers = await listHostUserMcpServers(hostId);
      if (epoch !== epochRef.current) return;
      setServers(hostServers);
      if (loopId && hostServers.length > 0) {
        const activeGrants = await listLoopMcpGrants(hostId, loopId, hostServers);
        if (epoch !== epochRef.current) return;
        setGrants(activeGrants);
      } else {
        setGrants([]);
      }
    } catch {
      if (epoch !== epochRef.current) return;
      setServers([]);
      setGrants([]);
    }
  }, [hostId, loopId]);

  useEffect(() => {
    if (disabled && loopId) return;
    void load();
    return () => {
      epochRef.current += 1;
    };
  }, [disabled, load, loopId]);

  if (servers.length === 0) return null;

  const pending = draft.pendingMcpGrants ?? [];

  const handleToggle = async (server: UserMcpServer, nextGranted: boolean): Promise<void> => {
    if (!loopId) {
      const nextPending = nextGranted
        ? [...pending.filter((item) => item.id !== server.id), server]
        : pending.filter((item) => item.id !== server.id);
      onUpdate({ pendingMcpGrants: nextPending });
      return;
    }
    const existing = grants.find((grant) => grant.serverId === server.id) ?? null;
    setBusyId(server.id);
    try {
      if (nextGranted) {
        await upsertLoopMcpGrant(hostId, loopId, server, existing);
      } else {
        await revokeLoopMcpGrant(hostId, loopId, server.id, existing?.version);
      }
      await load();
    } catch {
      showErrorToast(
        nextGranted
          ? "Couldn't grant MCP server access. Try again."
          : "Couldn't revoke MCP server access. Try again.",
        'loop:mcp-grant',
      );
    } finally {
      setBusyId(null);
    }
  };

  return (
    <Panel
      title="Custom MCP access"
      hint="Custom MCP servers are off by default for automated Loops until granted for this Loop."
    >
      {servers.map((server) => {
        const activeGrant = grants.find((grant) => grant.serverId === server.id && !grant.revokedAtMs);
        const granted = loopId
          ? Boolean(activeGrant)
          : pending.some((item) => item.id === server.id);
        const rowBusy = busyId === server.id;
        return (
          <PanelRow
            key={server.id}
            label={server.name}
            hint={server.type === 'http' ? 'HTTP MCP server' : 'Stdio MCP server'}
            control={(
              <input
                type="checkbox"
                role="switch"
                aria-label={`Allow ${server.name} for automated Runs`}
                checked={granted}
                disabled={disabled || rowBusy}
                onChange={(event) => void handleToggle(server, event.target.checked)}
                className="accent-primary disabled:opacity-50"
              />
            )}
          />
        );
      })}
    </Panel>
  );
}
