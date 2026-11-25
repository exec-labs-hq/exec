import { Icon } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import { ModelMakerIcon } from '../../../../components/brand/ModelMakerIcon.js';
import { CheckGlyph } from '../../../../components/icons/index.js';
import type { StudioImageModel } from '../../../../platform/tauri/studio/image-models.js';

/** One 28px catalog row: the maker's logo, the model name and the selected check. The blurb is the tooltip. */
export function ImageModelRow({ id, model, selected, active, onPick, onHover }: {
  id: string;
  model: StudioImageModel;
  selected: boolean;
  active: boolean;
  onPick: () => void;
  onHover: () => void;
}): React.JSX.Element {
  const row = (
    <button
      id={id}
      type="button"
      role="option"
      aria-selected={selected}
      tabIndex={-1}
      onMouseDown={(event) => event.preventDefault()}
      onMouseEnter={onHover}
      onClick={onPick}
      className={
        'flex h-7 w-full items-center gap-2 rounded-sm px-2 text-left outline-none transition-colors duration-(--duration-fast) focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ' +
        (active ? 'bg-muted' : 'interactive-surface')
      }
    >
      <span className="text-foreground"><ModelMakerIcon maker={model.maker} /></span>
      <span className="min-w-0 flex-1 truncate type-caption text-foreground">{model.name}</span>
      <span aria-hidden="true" className="grid h-3.5 w-3.5 shrink-0 place-items-center text-foreground">
        {selected && <Icon icon={CheckGlyph} size="xsm" color="inherit" />}
      </span>
    </button>
  );
  return model.blurb ? (
    <Tooltip content={model.blurb} hasHoverIndication={false}>
      {row}
    </Tooltip>
  ) : (
    row
  );
}
