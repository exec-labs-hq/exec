import { useState } from 'react';
import { ImageFileGlyph } from '../../../components/icons/index.js';
import { SettingsRowSkeleton } from '../../../components/skeletons/index.js';
import type { StudioImageModel } from '../../../platform/tauri/studio/image-models.js';
import type { MediaCatalogKind } from '../../../platform/tauri/studio/media-models.js';
import { isOssMode } from '../../../platform/oss/oss-mode.js';
import { useOssProviders } from '../../../platform/oss/useOssProviders.js';
import {
  SettingsButton,
  SettingsEmpty,
  SettingsError,
  SettingsGroup,
  SettingsHeader,
  SettingsInput,
  SettingsTabs,
  type SettingsTabOption,
} from '../primitives/public.js';
import { GenerationKindSection } from './components/GenerationKindSection.js';
import { GenerationOssUnconfiguredCard } from './components/GenerationOssUnconfiguredCard.js';
import { GenerationModelRow } from './components/GenerationModelRow.js';
import { partitionModels } from './model/image-models.js';
import { KIND_GLYPH } from './model/kind-glyph.js';
import { useGenerationSettings } from './useGenerationSettings.js';

const KIND_TABS: readonly SettingsTabOption<MediaCatalogKind>[] = [
  { value: 'image', label: 'Image', icon: KIND_GLYPH.image },
  { value: 'music', label: 'Music', icon: KIND_GLYPH.music },
  { value: 'voice', label: 'Voice', icon: KIND_GLYPH.voice },
  { value: 'sfx', label: 'Sound effects', icon: KIND_GLYPH.sfx },
  { value: 'transcribe', label: 'Captions', icon: KIND_GLYPH.transcribe },
];

const countNote = (count: number): string => `${count} ${count === 1 ? 'model' : 'models'}`;

export interface GenerationSettingsPageProps {
  onOpenGeneral?: (() => void) | undefined;
}

/** Which models Exec uses to create media across image, music, voice, sound effects, and captions. */
export function GenerationSettingsPage({ onOpenGeneral }: GenerationSettingsPageProps): React.JSX.Element {
  const [activeKind, setActiveKind] = useState<MediaCatalogKind>('image');
  const [query, setQuery] = useState('');
  const ossMode = isOssMode();
  const oss = useOssProviders();

  if (ossMode && oss.loading) {
    return (
      <>
        <SettingsHeader
          id="generation-heading"
          title="Generation"
          description="Choose the default model for new canvases on this device. Existing canvases keep their model."
          icon={ImageFileGlyph}
        />
        <div className="mt-4">
          <SettingsTabs
            value={activeKind}
            options={KIND_TABS}
            onChange={(kind) => { setActiveKind(kind); setQuery(''); }}
            ariaLabel="Generation media kinds"
            idPrefix="generation"
          />
        </div>
        <SettingsGroup title="Models" labelledBy="generation-oss-loading">
          <SettingsRowSkeleton count={3} hasAvatar={true} />
        </SettingsGroup>
      </>
    );
  }

  if (ossMode && !oss.status?.openrouter.configured) {
    return (
      <>
        <SettingsHeader
          id="generation-heading"
          title="Generation"
          description="Choose the default model for new canvases on this device. Existing canvases keep their model."
          icon={ImageFileGlyph}
        />
        <div className="mt-4">
          <SettingsTabs
            value={activeKind}
            options={KIND_TABS}
            onChange={(kind) => { setActiveKind(kind); setQuery(''); }}
            ariaLabel="Generation media kinds"
            idPrefix="generation"
          />
        </div>
        <div role="tabpanel" id="generation-panel" aria-labelledby={`generation-tab-${activeKind}`}>
          <GenerationOssUnconfiguredCard kind={activeKind} onOpenGeneral={onOpenGeneral} />
        </div>
      </>
    );
  }

  return (
    <ConfiguredGenerationSettings
      activeKind={activeKind}
      onChangeKind={(kind) => { setActiveKind(kind); setQuery(''); }}
      query={query}
      onChangeQuery={setQuery}
    />
  );
}

function ConfiguredGenerationSettings({
  activeKind,
  onChangeKind,
  query,
  onChangeQuery,
}: {
  activeKind: MediaCatalogKind;
  onChangeKind: (kind: MediaCatalogKind) => void;
  query: string;
  onChangeQuery: (query: string) => void;
}): React.JSX.Element {
  const {
    state,
    selected,
    saving,
    savingTarget,
    saveFailed,
    refreshing,
    refreshFailed,
    refresh,
    choose,
    retry,
  } = useGenerationSettings();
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

      <div className="mt-4">
        <SettingsTabs
          value={activeKind}
          options={KIND_TABS}
          onChange={onChangeKind}
          ariaLabel="Generation media kinds"
          idPrefix="generation"
        />
      </div>

      <div role="tabpanel" id="generation-panel" aria-labelledby={`generation-tab-${activeKind}`}>
        {activeKind !== 'image' ? (
          <GenerationKindSection key={activeKind} kind={activeKind} query={query} />
        ) : (
          <>
            {saveFailed && (
              <SettingsError title="Couldn't save" message="Your default did not change. Try again." />
            )}
            {refreshFailed && state.status === 'ready' && (
              <SettingsError
                title="Couldn't refresh models"
                message="Showing the previously loaded list. Try again."
                action={{ label: 'Try again', onClick: refresh }}
              />
            )}
            {state.status === 'loading' && (
              <SettingsGroup title="Image" labelledBy="generation-image-heading">
                <SettingsRowSkeleton count={4} hasAvatar={true} />
              </SettingsGroup>
            )}
            {state.status === 'failed' && (
              <>
                <SettingsError
                  title="Models are unavailable"
                  message="Check your connection, then try again."
                  action={{ label: 'Try again', onClick: retry }}
                />
                <SettingsGroup title="Image" labelledBy="generation-image-heading">
                  <SettingsEmpty title="Models unavailable" description="Image models couldn't be loaded right now." />
                </SettingsGroup>
              </>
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
                        onChange={onChangeQuery}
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
      </div>
    </>
  );
}
