import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { ErrorNotice } from '../../../../components/ErrorNotice.js';
import { CheckGlyph, ChevronDownGlyph, ChevronRightGlyph, SearchGlyph } from '../../../../components/icons/index.js';
import { PickerMenuSkeleton } from '../../../../components/skeletons/index.js';
import { openOssGeneralSettings } from '../../../../platform/oss/oss-providers.js';
import type { StudioImageModel } from '../../../../platform/tauri/studio/image-models.js';
import { useFloatingPosition } from '../../../conversations/composer/components/useFloatingPosition.js';
import { catalogSections } from '../model/image-catalog.js';
import type { ImageModelState } from '../runtime/useImageModelChoice.js';
import { ImageModelRow } from './ImageModelRow.js';

const SAVE_FAILED = "Couldn't save the default. Try again.";
const label = 'px-2 pb-0.5 pt-1.5 text-[11.5px] font-medium text-muted-foreground tabular-nums';

/** Search, Recommended, All models and the per-canvas default; model names come only from the catalog. */
export function CanvasImageModelMenu({ state, onPick, onClose, onSetDefault, embedded = false }: {
  state: ImageModelState;
  onPick: (ref: string) => void;
  onClose: () => void;
  /** Resolves true when the project default was saved. */
  onSetDefault: (model: StudioImageModel) => Promise<boolean>;
  embedded?: boolean;
}): React.JSX.Element {
  const { catalog, choice, saved } = state;
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState(false);
  const [active, setActive] = useState(0);
  const [saveFailed, setSaveFailed] = useState(false);
  const dialog = useRef<HTMLDivElement>(null);
  const allModelsId = useId();
  const { placement, alignRight, maxHeight } = useFloatingPosition({
    enabled: !embedded,
    targetRef: dialog,
    preferredPlacement: 'top',
    maxAllowedHeight: 352,
    menuWidth: 256,
  });
  const sections = catalog.catalog ? catalogSections(catalog.catalog, query) : null;
  useEffect(() => { if (!catalog.catalog) dialog.current?.focus(); }, [catalog.catalog]);
  const searching = query.trim() !== '';
  const showAll = expanded || searching;
  const rows = sections ? [...sections.recommended, ...(showAll ? sections.all : [])] : [];
  const current = catalog.catalog?.models.find((model) => model.ref === choice.ref) ?? null;
  const row = (model: StudioImageModel, index: number) => (
    <ImageModelRow
      key={`${index}:${model.ref}`}
      id={`image-model-option-${index}`}
      model={model}
      selected={model.ref === choice.ref}
      active={index === active}
      onPick={() => onPick(model.ref)}
      onHover={() => setActive(index)}
    />
  );
  const onKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onClose(); return; }
    if (rows.length === 0) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      const next =
        event.key === 'Home'
          ? 0
          : event.key === 'End'
            ? rows.length - 1
            : Math.max(0, Math.min(rows.length - 1, active + (event.key === 'ArrowDown' ? 1 : -1)));
      setActive(next);
      dialog.current?.querySelector<HTMLElement>(`#image-model-option-${next}`)?.scrollIntoView?.({ block: 'nearest' });
    } else if (event.key === 'Enter' && rows[active]) {
      event.preventDefault();
      onPick(rows[active]!.ref);
    }
  };
  const makeDefault = async (): Promise<void> => {
    if (!current) return;
    setSaveFailed(!(await onSetDefault(current)));
  };
  const isDefault = current !== null && saved.model === current.ref;
  const positionClass = placement === 'bottom' ? 'top-[calc(100%+6px)]' : 'bottom-[calc(100%+6px)]';
  const alignClass = alignRight ? 'right-0' : 'left-0';
  return (
    <div
      ref={dialog}
      role={embedded ? undefined : 'dialog'}
      tabIndex={-1}
      aria-label={embedded ? undefined : 'Generate model'}
      onKeyDown={onKeyDown}
      style={!embedded && maxHeight ? { maxHeight: `${maxHeight}px` } : undefined}
      className={
        embedded
          ? 'flex max-h-64 w-full flex-col overflow-hidden outline-none'
          : `absolute ${positionClass} ${alignClass} z-40 flex max-h-[22rem] w-64 flex-col overflow-hidden rounded-card border border-border-strong bg-floating-panel shadow-floating outline-none`
      }
    >
      {sections && (
        <div className="flex h-8 shrink-0 items-center gap-2 border-b border-border px-2.5 text-muted-foreground transition-colors duration-(--duration-fast) focus-within:border-border-strong">
          <Icon icon={SearchGlyph} size="xsm" color="inherit" />
          <input
            autoFocus
            value={query}
            onChange={(event) => { setQuery(event.target.value); setActive(0); }}
            placeholder="Search models"
            aria-label="Search models"
            role="combobox"
            aria-expanded="true"
            aria-activedescendant={rows[active] ? `image-model-option-${active}` : undefined}
            className="h-full min-w-0 flex-1 bg-transparent type-caption text-foreground outline-none placeholder:text-muted-foreground"
          />
        </div>
      )}
      <div className="quiet-scrollbar min-h-0 flex-1 overflow-y-auto overscroll-contain p-1">
        {!sections && catalog.status === 'error' ? (
          catalog.unconfigured ? (
            <div role="status" className="flex flex-col gap-2 px-2.5 py-2.5">
              <div className="space-y-0.5">
                <p className="type-caption font-medium text-foreground">
                  OpenRouter API key required
                </p>
                <p className="type-hint normal-case tracking-normal text-muted-foreground">
                  Configure your OpenRouter key in Settings to generate images.
                </p>
              </div>
              <div>
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    openOssGeneralSettings();
                  }}
                  className="h-6 rounded-compact-control bg-primary px-2.5 type-caption font-medium text-primary-foreground transition-opacity duration-(--duration-fast) hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  Open Settings
                </button>
              </div>
            </div>
          ) : (
            <>
              <ErrorNotice title="Couldn't load models" action={{ label: 'Try again', onClick: catalog.retry }} />
              <div className="flex items-center justify-between gap-2 px-2 py-2">
                <span className="type-caption text-muted-foreground">Models unavailable</span>
                <button
                  type="button"
                  onClick={catalog.retry}
                  className="h-6 rounded-compact-control px-2 type-caption font-medium text-foreground transition-colors duration-(--duration-fast) interactive-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  Try again
                </button>
              </div>
            </>
          )
        ) : !sections ? (
          <PickerMenuSkeleton count={4} />
        ) : (
          <>
            {sections.recommended.length > 0 && <p className={label}>Recommended</p>}
            {sections.recommended.length > 0 && (
              <div role="listbox" aria-label="Recommended">{sections.recommended.map((model, index) => row(model, index))}</div>
            )}
            {searching ? <p className={label}>All models ({sections.all.length})</p> : (
              <button
                type="button"
                aria-expanded={expanded}
                aria-controls={allModelsId}
                onClick={() => setExpanded((value) => !value)}
                className={label + ' flex min-h-6 w-full items-center justify-between rounded-compact-control transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'}
              >
                <span>All models ({sections.all.length})</span>
                <Icon icon={expanded ? ChevronDownGlyph : ChevronRightGlyph} size="xsm" color="secondary" />
              </button>
            )}
            <div id={allModelsId}>
              {showAll && (
                <div role="listbox" aria-label="All models">
                  {sections.all.map((model, index) => row(model, sections.recommended.length + index))}
                </div>
              )}
            </div>
            {rows.length === 0 && searching && <p className="px-2 py-2 type-caption text-muted-foreground">No matching models</p>}
          </>
        )}
      </div>
      {current && (
        <div className="shrink-0 border-t border-border p-1">
          <button
            type="button"
            role="checkbox"
            aria-checked={isDefault}
            disabled={isDefault}
            onClick={() => void makeDefault()}
            className="flex h-7 w-full items-center gap-2 rounded-sm px-2 text-left type-caption text-foreground transition-colors duration-(--duration-fast) interactive-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:text-muted-foreground disabled:hover:bg-transparent"
          >
            <span aria-hidden="true" className="grid h-3.5 w-3.5 shrink-0 place-items-center rounded-sm border border-border-strong text-[10px] leading-none">{isDefault && <Icon icon={CheckGlyph} size="xsm" color="inherit" />}</span>
            Use as default for this canvas
          </button>
          {saveFailed && <ErrorNotice title={SAVE_FAILED} onDismiss={() => setSaveFailed(false)} />}
        </div>
      )}
    </div>
  );
}
