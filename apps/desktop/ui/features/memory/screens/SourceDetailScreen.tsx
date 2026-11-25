import { useState } from 'react';
import type { ContentLevel, SourceDescriptor, SourceMcpConfigResult } from '../model/types.js';
import {
  SettingsButton,
  SettingsError,
  SettingsGroup,
  SettingsRow,
  SettingsSegmented,
  SettingsStatus,
} from '../../settings/public.js';
import { HarnessIcon } from '../../agents/HarnessIcon.js';
import { MemoryConfirmDialog } from '../components/MemoryConfirmDialog.js';
import { SourceMemoryTools } from '../components/SourceMemoryTools.js';
import { formatBytes, formatCount } from '../model/format.js';
import { BackLink } from '../components/BackLink.js';

export interface SourceDetailScreenProps {
  source: SourceDescriptor;
  onBack: () => void;
  onToggleEnabled: (sourceId: string, enabled: boolean) => Promise<void>;
  onContentLevelChange: (sourceId: string, level: ContentLevel) => Promise<void>;
  onSyncSource: (sourceId: string) => Promise<void>;
  onPurgeData: (sourceId: string) => Promise<void>;
  onSetupMcp?: (sourceId: string) => Promise<SourceMcpConfigResult | void>;
}

function formatTimeAgo(timestampSec?: number | null): string {
  if (!timestampSec) return 'Not yet synced';
  const secondsAgo = Math.max(0, Math.floor((Date.now() - timestampSec * 1000) / 1000));
  if (secondsAgo < 60) return 'Just now';
  const minutesAgo = Math.floor(secondsAgo / 60);
  if (minutesAgo < 60) return `${minutesAgo} minute${minutesAgo === 1 ? '' : 's'} ago`;
  const hoursAgo = Math.floor(minutesAgo / 60);
  if (hoursAgo < 24) return `${hoursAgo} hour${hoursAgo === 1 ? '' : 's'} ago`;
  const daysAgo = Math.floor(hoursAgo / 24);
  return `${daysAgo} day${daysAgo === 1 ? '' : 's'} ago`;
}

export function SourceDetailScreen({
  source,
  onBack,
  onToggleEnabled,
  onContentLevelChange,
  onSyncSource,
  onPurgeData,
  onSetupMcp,
}: SourceDetailScreenProps): React.JSX.Element {
  const [showPurgeModal, setShowPurgeModal] = useState(false);
  const [isPurging, setIsPurging] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const reportFailure = (message: string) => {
    setActionError(message);
  };

  const handleSync = async () => {
    setActionError(null);
    try {
      setIsSyncing(true);
      await onSyncSource(source.id);
    } catch {
      reportFailure("Couldn't sync this memory source. Try again.");
    } finally {
      setIsSyncing(false);
    }
  };

  const handlePurge = async () => {
    setActionError(null);
    try {
      setIsPurging(true);
      await onPurgeData(source.id);
      setShowPurgeModal(false);
    } catch {
      reportFailure("Couldn't remove imported session data. Try again.");
    } finally {
      setIsPurging(false);
    }
  };

  const isScanning = source.status === 'scanning' || isSyncing;

  return (
    <div className="flex flex-col gap-6">
      <BackLink label="Memory sources" onClick={onBack} />

      <div className="flex items-start justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="mt-1">
            <HarnessIcon harnessId={source.harness_id} label={source.display_name} size="lg" />
          </div>
          <div>
            <h1 className="type-display text-foreground">{source.display_name}</h1>
            <p className="mt-1 type-caption text-muted-foreground">
              Automatically collect visible coding sessions.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {source.status === 'degraded' && (
            <SettingsStatus label="Needs attention" tone="attention" />
          )}
          {source.status === 'unavailable' && (
            <SettingsStatus label="Not found" tone="neutral" />
          )}
          {source.status === 'healthy' && (
            <SettingsStatus label="Up to date" tone="neutral" />
          )}
          <SettingsButton
            label={isScanning ? 'Syncing...' : 'Sync now'}
            variant="secondary"
            disabled={!source.enabled || isScanning}
            onClick={handleSync}
          />
        </div>
      </div>

      {actionError && !showPurgeModal && (
        <SettingsError message={actionError} onDismiss={() => setActionError(null)} />
      )}

      <SettingsGroup title="Collection">
        <SettingsRow
          title="Collect sessions"
          control={
            <SettingsSegmented
              value={source.enabled ? 'on' : 'off'}
              options={[
                { value: 'on', label: 'On' },
                { value: 'off', label: 'Off' },
              ]}
              onChange={(v) => {
                setActionError(null);
                void onToggleEnabled(source.id, v === 'on').catch(() => {
                  reportFailure("Couldn't update session collection. Try again.");
                });
              }}
              ariaLabel="Toggle session collection"
            />
          }
        />

        {source.capabilities.can_choose_content_level && (
          <SettingsRow
            title="Content"
            description="Control granularity of captured messages and tool details"
            control={
              <SettingsSegmented<ContentLevel>
                value={source.content_level}
                options={[
                  { value: 'metadata', label: 'Details' },
                  { value: 'visible_content', label: 'Messages & tools' },
                  { value: 'tools_and_output', label: 'Full activity' },
                ]}
                onChange={(lvl) => {
                  setActionError(null);
                  void onContentLevelChange(source.id, lvl).catch(() => {
                    reportFailure("Couldn't update content capture level. Try again.");
                  });
                }}
                ariaLabel="Select content capture level"
              />
            }
          />
        )}
      </SettingsGroup>

      <SettingsGroup title="Synchronization">
        {source.discovered_count !== null && source.discovered_count !== undefined && (
          <SettingsRow
            title="Sessions found"
            control={<span className="type-caption tabular-nums text-foreground">{formatCount(source.discovered_count)}</span>}
          />
        )}
        {source.imported_count !== null && source.imported_count !== undefined && (
          <SettingsRow
            title="Activity collected"
            description="Messages and tool events stored from those sessions"
            control={<span className="type-caption tabular-nums text-foreground">{formatCount(source.imported_count)} events</span>}
          />
        )}
        <SettingsRow
          title="Last successful sync"
          control={
            <span className="type-caption text-foreground">
              {formatTimeAgo(source.last_checked_at)}
            </span>
          }
        />
        <SettingsRow
          title="Coverage"
          control={
            <span className="type-caption text-foreground capitalize">
              {source.coverage.replace('_', ' ')}
            </span>
          }
        />
      </SettingsGroup>

      {source.capabilities.can_configure_mcp && onSetupMcp && (
        <SourceMemoryTools source={source} onSetup={onSetupMcp} />
      )}

      {source.capabilities.can_remove_imported_data && (
        <SettingsGroup title="Data">
          <SettingsRow
            title="Stored locally"
            description={formatBytes(source.stored_bytes ?? 0)}
            control={
              <SettingsButton
                label="Remove"
                variant="danger"
                onClick={() => setShowPurgeModal(true)}
              />
            }
          />
        </SettingsGroup>
      )}

      <MemoryConfirmDialog
        isOpen={showPurgeModal}
        title="Remove imported session data?"
        description="This removes Exec's imported copy only. The agent's original sessions on this Mac remain untouched."
        confirmLabel="Remove data"
        isDanger={true}
        isBusy={isPurging}
        error={showPurgeModal ? actionError : null}
        onConfirm={handlePurge}
        onCancel={() => {
          setShowPurgeModal(false);
          setActionError(null);
        }}
      />

    </div>
  );
}
