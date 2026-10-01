import React from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { BackGlyph } from '../../../components/icons/index.js';
import {
  SettingsButton,
  SettingsGroup,
} from '../../settings/public.js';
import { SourceStatusCard } from '../components/SourceStatusCard.js';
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
          onClick={syncAll}
          busy={loading}
        />
      </div>

      {error && managedAgents.length === 0 && terminalAgents.length === 0 ? (
        <div className="flex flex-col items-center justify-center min-h-[300px] w-full text-center px-6 py-12 rounded-sm border border-destructive/30 bg-destructive/5 my-auto">
          <div className="flex size-14 items-center justify-center rounded-sm bg-destructive/10 text-destructive mb-4 shadow-panel">
            <svg className="size-7" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.75} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
            </svg>
          </div>
          <h3 className="text-base font-semibold tracking-tight text-foreground">
            Could not load memory sources
          </h3>
          <p className="mt-1.5 max-w-sm text-xs text-muted-foreground leading-relaxed">
            {error}
          </p>
          <div className="mt-5">
            <SettingsButton
              label="Retry"
              variant="secondary"
              onClick={() => void refresh()}
            />
          </div>
        </div>
      ) : loading && managedAgents.length === 0 && terminalAgents.length === 0 ? (
        <MemoryListSkeleton rows={4} hasIcon={true} />
      ) : managedAgents.length === 0 && terminalAgents.length === 0 ? (
        <div className="flex flex-col items-center justify-center min-h-[300px] w-full text-center px-6 py-12 rounded-sm border border-dashed border-border/70 bg-card/20 my-auto">
          <h3 className="text-base font-semibold tracking-tight text-foreground">
            No memory sources found
          </h3>
          <p className="mt-1.5 max-w-sm text-xs text-muted-foreground leading-relaxed">
            No supported coding agents were detected on this Mac.
          </p>
        </div>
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
