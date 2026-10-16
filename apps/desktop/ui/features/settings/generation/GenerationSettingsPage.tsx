import { ModelMakerIcon } from '../../../components/brand/ModelMakerIcon.js';
import { ImageFileGlyph } from '../../../components/icons/index.js';
import { LoadingIndicator } from '../../../components/LoadingIndicator.js';
import {
  SettingsButton, SettingsError, SettingsGroup, SettingsHeader, SettingsRow, SettingsStatus,
} from '../primitives/public.js';
import { fromPrice, orderedModels } from './model/image-models.js';
import { useGenerationSettings } from './useGenerationSettings.js';

/** Which models Exec uses to create media. Image is the first kind; others join it as their own groups. */
export function GenerationSettingsPage(): React.JSX.Element {
  const { state, selected, saving, saveFailed, choose, retry } = useGenerationSettings();
  return (
    <>
      <SettingsHeader
        id="generation-heading"
        title="Generation"
        description="Choose the models Exec uses to create images and other media for you."
        icon={ImageFileGlyph}
      />
      {state.status === 'loading' && (
        <div className="mt-6 px-1"><LoadingIndicator label="Loading models" labelClassName="type-caption text-muted-foreground" /></div>
      )}
      {state.status === 'failed' && (
        <SettingsError
          title="Models are unavailable"
          message="Check your connection, then try again."
          action={{ label: 'Try again', onClick: retry }}
        />
      )}
      {state.status === 'ready' && (
        <SettingsGroup
          title="Image"
          labelledBy="generation-image-heading"
          note="Default for new canvases on this device. A canvas keeps the model it already has."
          action={state.deviceDefault !== null && (
            <SettingsButton label="Use recommended" variant="quiet" busy={saving} disabled={saving} onClick={() => void choose(null)} />
          )}
        >
          {saveFailed && <div className="px-3.5 py-3"><SettingsError title="Couldn't save" message="Your default did not change. Try again." /></div>}
          {orderedModels(state.catalog.models).map((model) => (
            <SettingsRow
              key={model.ref}
              leading={<span className="text-foreground"><ModelMakerIcon maker={model.maker} /></span>}
              title={model.name}
              description={model.blurb || model.maker}
              hint={[model.maker, fromPrice(model)].filter(Boolean).join(' · ')}
              control={model.ref === selected
                ? <SettingsStatus label="Default" tone="success" />
                : <SettingsButton label="Use as default" variant="quiet" disabled={saving} onClick={() => void choose(model.ref)} />}
            />
          ))}
        </SettingsGroup>
      )}
    </>
  );
}
