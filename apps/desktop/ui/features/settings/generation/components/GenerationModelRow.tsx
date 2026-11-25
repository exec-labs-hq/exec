import { ModelMakerIcon } from '../../../../components/brand/ModelMakerIcon.js';
import { CheckGlyph } from '../../../../components/icons/index.js';
import { SemanticToken } from '../../../../components/SemanticToken.js';
import type { StudioImageModel } from '../../../../platform/tauri/studio/image-models.js';
import type { StudioMediaModel } from '../../../../platform/tauri/studio/media-models.js';
import { SettingsButton, SettingsStatus } from '../../primitives/public.js';
import { displayModelName, modelPrice } from '../model/image-models.js';
import { KIND_GLYPH } from '../model/kind-glyph.js';

export function GenerationModelRow({
  model,
  isSelected,
  isSavingThis,
  saving,
  onSelect,
}: {
  model: StudioImageModel | StudioMediaModel;
  isSelected: boolean;
  isSavingThis: boolean;
  saving: boolean;
  onSelect: (ref: string) => void;
}): React.JSX.Element {
  const price = modelPrice(model);
  return (
    <div
      className={
        'group flex items-center justify-between gap-3 px-3.5 py-2.5 transition-colors duration-(--duration-fast) '
        + (isSelected ? 'bg-muted/40' : 'interactive-surface')
      }
    >
      <div className="flex min-w-0 flex-1 items-center gap-2.5">
        <span
          className={
            'flex size-7 shrink-0 items-center justify-center rounded-sm border shadow-inset-hairline transition-colors duration-(--duration-fast) '
            + (isSelected
              ? 'border-border-strong bg-card text-foreground'
              : 'border-border/80 bg-card/70 text-foreground group-hover:border-border-strong group-hover:bg-card')
          }
        >
          <ModelMakerIcon maker={model.maker} className="size-3.5" fallback={KIND_GLYPH['kind' in model ? (model.kind ?? 'image') : 'image']} />
        </span>
        <p className="truncate type-caption font-medium text-foreground">{displayModelName(model)}</p>
      </div>
      <div className="flex shrink-0 items-center gap-2.5">
        {price && (
          <span title={price.description} className="inline-flex shrink-0">
            <SemanticToken
              tone="neutral"
              size="sm"
              label={price.label}
              description={price.description}
              className="tabular-nums"
            />
          </span>
        )}
        <span className="flex min-w-28 justify-end">
          {isSelected ? (
            <SettingsStatus label="Default" tone="success" icon={CheckGlyph} />
          ) : (
            <SettingsButton
              label="Use as default"
              variant="quiet"
              busy={isSavingThis}
              busyLabel="Saving"
              disabled={saving}
              onClick={() => onSelect(model.ref)}
            />
          )}
        </span>
      </div>
    </div>
  );
}
