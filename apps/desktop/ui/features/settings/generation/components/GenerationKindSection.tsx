import { SettingsRowSkeleton } from '../../../../components/skeletons/index.js';
import type { MediaCatalogKind, StudioMediaModel } from '../../../../platform/tauri/studio/media-models.js';
import {
  SettingsEmpty,
  SettingsError,
  SettingsGroup,
} from '../../primitives/public.js';
import { partitionModels } from '../model/image-models.js';
import { useKindGenerationSettings } from '../useKindGenerationSettings.js';
import { GenerationModelRow } from './GenerationModelRow.js';

const KIND_TITLES: Record<Exclude<MediaCatalogKind, 'image'>, string> = {
  music: 'Music models',
  voice: 'Voice models',
  sfx: 'Sound effect models',
  transcribe: 'Caption models',
};

const countNote = (count: number): string => `${count} ${count === 1 ? 'model' : 'models'}`;

export function GenerationKindSection({
  kind,
  query,
}: {
  kind: Exclude<MediaCatalogKind, 'image'>;
  query: string;
}): React.JSX.Element {
  const { state, selected, saving, savingTarget, saveFailed, choose, retry } =
    useKindGenerationSettings(kind);
  const headingId = `generation-${kind}-heading`;
  const title = KIND_TITLES[kind];

  const renderRows = (models: readonly StudioMediaModel[]) =>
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
      {kind === 'sfx' && (
        <p className="mt-3 type-caption text-muted-foreground">
          Experimental - sound effect models are still maturing in upstream quality.
        </p>
      )}
      {saveFailed && (
        <SettingsError title="Couldn't save" message="Your default did not change. Try again." />
      )}
      {state.status === 'loading' && (
        <SettingsGroup title={title} labelledBy={headingId}>
          <SettingsRowSkeleton count={3} hasAvatar={true} />
        </SettingsGroup>
      )}
      {state.status === 'failed' && (
        <>
          <SettingsError
            title="Models are unavailable"
            message="Check your connection, then try again."
            action={{ label: 'Try again', onClick: retry }}
          />
          <SettingsGroup title={title} labelledBy={headingId}>
            <SettingsEmpty title="Models unavailable" description={`${title} couldn't be loaded right now.`} />
          </SettingsGroup>
        </>
      )}
      {state.status === 'ready' && (() => {
        const { filtered } = partitionModels(state.catalog.models, query);
        if (filtered.length === 0) {
          return (
            <SettingsGroup title={title} labelledBy={headingId}>
              <SettingsEmpty
                title="No models available"
                description="No models match your filter right now."
              />
            </SettingsGroup>
          );
        }
        return (
          <SettingsGroup
            title={title}
            labelledBy={headingId}
            note={countNote(filtered.length)}
          >
            {renderRows(filtered)}
          </SettingsGroup>
        );
      })()}
    </>
  );
}
