import { useState } from 'react';
import { ImageFileGlyph } from '../../../components/icons/index.js';
import { SettingsRowSkeleton } from '../../../components/skeletons/index.js';
import type { StudioImageModel } from '../../../platform/tauri/studio/image-models.js';
import type { MediaCatalogKind } from '../../../platform/tauri/studio/media-models.js';
import {
  SettingsButton,
  SettingsEmpty,
  SettingsError,
  SettingsGroup,
  SettingsHeader,
  SettingsInput,
} from '../primitives/public.js';
import { GenerationKindSection } from './components/GenerationKindSection.js';
import { GenerationModelRow } from './components/GenerationModelRow.js';
import { partitionModels } from './model/image-models.js';
import { useGenerationSettings } from './useGenerationSettings.js';

const KIND_TABS: readonly { kind: MediaCatalogKind; label: string }[] = [
  { kind: 'image', label: 'Image' },
  { kind: 'music', label: 'Music' },
  { kind: 'voice', label: 'Voice' },
  { kind: 'sfx', label: 'Sound effects' },
  { kind: 'transcribe', label: 'Captions' },
];

const countNote = (count: number): string => `${count} ${count === 1 ? 'model' : 'models'}`;

/** Which models Exec uses to create media across image, music, voice, sound effects, and captions. */
export function GenerationSettingsPage(): React.JSX.Element {
  const [activeKind, setActiveKind] = useState<MediaCatalogKind>('image');
  const [query, setQuery] = useState('');
  const { state, selected, saving, savingTarget, saveFailed, refreshing, refresh, choose, retry } =
    useGenerationSettings();

  const renderRows = (models: readonly StudioImageModel[]) =>
    models.map((model) => (
      <GenerationModelRow
        key={model.ref}
        model={model}
        isSelected={model.ref === selected}
        isSavingThis={savingTarget === model.ref}
        saving={saving}
        onSelect={(ref) => void choose(ref)}
      />
    ));

  return (
    <>
      <SettingsHeader
        id="generation-heading"
        title="Generation"
        description="Choose the default model for new canvases on this device. Existing canvases keep their model."
        icon={ImageFileGlyph}
        actions={
          activeKind === 'image' && state.status === 'ready' ? (
            <SettingsButton
              label="Refresh"
              variant="quiet"
              busy={refreshing}
              busyLabel="Refreshing"
              disabled={saving}
              onClick={() => void refresh()}
            />
          ) : undefined
        }
      />

      <div
        role="tablist"
        aria-label="Generation media kinds"
        className="mt-3 flex flex-wrap gap-1 rounded-card border border-border bg-card p-1"
      >
        {KIND_TABS.map((item) => (
          <button
            key={item.kind}
            type="button"
            role="tab"
            aria-selected={activeKind === item.kind}
            onClick={() => setActiveKind(item.kind)}
            className={
              'rounded-sm px-2.5 py-1 type-caption font-medium transition-colors duration-(--duration-fast) ' +
              (activeKind === item.kind
                ? 'bg-muted text-foreground'
                : 'text-muted-foreground interactive-surface')
            }
          >
            {item.label}
          </button>
        ))}
      </div>

      {activeKind !== 'image' ? (
        <GenerationKindSection key={activeKind} kind={activeKind} query={query} />
      ) : (
        <>
          {saveFailed && (
            <SettingsError title="Couldn't save" message="Your default did not change. Try again." />
          )}
          {state.status === 'loading' && (
            <SettingsGroup title="Image" labelledBy="generation-image-heading">
              <SettingsRowSkeleton count={4} hasAvatar={true} />
            </SettingsGroup>
          )}
          {state.status === 'failed' && (
            <SettingsError
              title="Models are unavailable"
              message="Check your connection, then try again."
              action={{ label: 'Try again', onClick: retry }}
            />
          )}
          {state.status === 'ready' && (() => {
            const { recommended, more, filtered } = partitionModels(state.catalog.models, query);
            const trimmed = query.trim();
            const isSearching = trimmed.length > 0;
            return (
              <>
                {state.catalog.models.length > 4 && (
                  <div className="mt-4">
                    <label className="sr-only" htmlFor="generation-model-filter">
                      Filter models
                    </label>
                    <SettingsInput
                      id="generation-model-filter"
                      type="search"
                      value={query}
                      onChange={setQuery}
                      placeholder="Filter models by name or maker"
                    />
                  </div>
                )}
                {state.catalog.models.length === 0 ? (
                  <SettingsGroup title="Image" labelledBy="generation-image-heading">
                    <SettingsEmpty
                      title="No image models available"
                      description="No image models are enabled right now."
                    />
                  </SettingsGroup>
                ) : filtered.length === 0 ? (
                  <SettingsGroup title="Matching models" labelledBy="generation-search-heading">
                    <SettingsEmpty
                      title={`No models match "${trimmed}".`}
                      description="Try another model or maker name."
                    />
                  </SettingsGroup>
                ) : !isSearching && recommended.length > 0 && more.length > 0 ? (
                  <>
                    <SettingsGroup
                      title="Recommended"
                      labelledBy="generation-recommended-heading"
                      note={countNote(recommended.length)}
                    >
                      {renderRows(recommended)}
                    </SettingsGroup>
                    <SettingsGroup
                      title="More models"
                      labelledBy="generation-more-heading"
                      note={countNote(more.length)}
                    >
                      {renderRows(more)}
                    </SettingsGroup>
                  </>
                ) : (
                  <SettingsGroup
                    title={isSearching ? 'Matching models' : 'Image models'}
                    labelledBy="generation-image-heading"
                    note={countNote(filtered.length)}
                  >
                    {renderRows(filtered)}
                  </SettingsGroup>
                )}
              </>
            );
          })()}
        </>
      )}
    </>
  );
}
