import React from 'react';
import { BackGlyph } from '../../../components/icons/index.js';
import {
  SettingsButton,
  SettingsError,
  SettingsGroup,
} from '../../settings/public.js';
import { SourceStatusCard } from '../components/SourceStatusCard.js';
import { EmptyStateCard } from '../../../components/EmptyStateCard.js';
import { MemoryListSkeleton } from '../components/MemoryListSkeleton.js';
import { useSources } from '../runtime/useSources.js';

export interface SourcesScreenProps {
  onBack: () => void;
  onOpenSource: (sourceId: string) => void;
}

export function SourcesScreen({
  onBack,
  onOpenSource,
}: SourcesScreenProps): React.JSX.Element {
  const {
    managedAgents,
    terminalAgents,
    loading,
    error,
    refresh,
    syncAll,
  } = useSources();

  return (
    <div className="flex flex-col gap-6">
      <div className="self-start">
        <SettingsButton
          label="Memory"
          icon={BackGlyph}
          variant="quiet"
          onClick={onBack}
        />
      </div>

      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-foreground">
            Memory sources
          </h1>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Automatic collection from supported agents on this Mac.
          </p>
        </div>
        <SettingsButton
          label="Sync all now"
          variant="secondary"
          onClick={() => void syncAll()}
          busy={loading}
        />
      </div>

      {error && (
        <SettingsError
          title="Could not load memory sources"
          message={error}
          action={{ label: 'Try again', onClick: () => refresh() }}
        />
      )}

      {error && managedAgents.length === 0 && terminalAgents.length === 0 ? (
        <EmptyStateCard
          variant="hero"
          title="Memory sources unavailable"
          description="Sources couldn't be loaded right now."
          action={<SettingsButton label="Try again" variant="secondary" onClick={() => void refresh()} />}
          className="min-h-[300px] w-full my-auto"
        />
      ) : loading && managedAgents.length === 0 && terminalAgents.length === 0 ? (
        <MemoryListSkeleton rows={4} hasIcon={true} />
      ) : managedAgents.length === 0 && terminalAgents.length === 0 ? (
        <EmptyStateCard
          variant="hero"
          title="No memory sources found"
          description="No supported coding agents were detected on this Mac."
          className="min-h-[300px] w-full my-auto"
        />
      ) : (
        <>
          {managedAgents.length > 0 && (
            <SettingsGroup title="Managed agents">
              {managedAgents.map((source) => (
                <SourceStatusCard
                  key={source.id}
                  source={source}
                  onClick={() => onOpenSource(source.id)}
                />
              ))}
            </SettingsGroup>
          )}

          {terminalAgents.length > 0 && (
            <SettingsGroup title="Terminal agents">
              {terminalAgents.map((source) => (
                <SourceStatusCard
                  key={source.id}
                  source={source}
                  onClick={() => onOpenSource(source.id)}
                />
              ))}
            </SettingsGroup>
          )}
        </>
      )}
    </div>
  );
}
