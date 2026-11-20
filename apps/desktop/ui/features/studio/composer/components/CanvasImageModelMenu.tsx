import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { CheckGlyph, ChevronDownGlyph, ChevronRightGlyph } from '../../../../components/icons/index.js';
import { PickerMenuSkeleton } from '../../../../components/skeletons/index.js';
import type { StudioImageModel } from '../../../../platform/tauri/studio/image-models.js';
import { catalogSections } from '../model/image-catalog.js';
import type { ImageModelState } from '../runtime/useImageModelChoice.js';
import { ImageModelRow } from './ImageModelRow.js';

const SAVE_FAILED = "Couldn't save the default. Try again.";
const label = 'px-2 pb-0.5 pt-1.5 text-hint font-medium text-muted-foreground';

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
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      setActive((value) => Math.max(0, Math.min(rows.length - 1, value + (event.key === 'ArrowDown' ? 1 : -1))));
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
  return (
    <div
      ref={dialog}
      role={embedded ? undefined : 'dialog'}
      tabIndex={-1}
      aria-label={embedded ? undefined : 'Generate model'}
      onKeyDown={onKeyDown}
      className={
        embedded
          ? 'flex max-h-64 w-full flex-col overflow-hidden outline-none'
          : 'absolute bottom-[calc(100%+6px)] left-0 z-40 flex max-h-[22rem] w-64 flex-col overflow-hidden rounded-card border border-border-strong bg-card shadow-floating outline-none'
      }
    >
      {sections && <input
        autoFocus
        value={query}
        onChange={(event) => { setQuery(event.target.value); setActive(0); }}
        placeholder="Search models"
        aria-label="Search models"
        role="combobox"
        aria-expanded="true"
        aria-activedescendant={rows[active] ? `image-model-option-${active}` : undefined}
        className="h-8 shrink-0 border-b border-border bg-transparent px-3 type-caption text-foreground outline-none placeholder:text-muted-foreground"
      />}
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1">
        {!sections && catalog.status === 'error' ? (
          <div className="flex items-center justify-between gap-2 px-2 py-2">
            <span className="type-caption text-muted-foreground">Couldn&apos;t load models</span>
            <button type="button" onClick={catalog.retry} className="h-6 rounded-sm px-1.5 type-caption text-foreground interactive-surface">Try again</button>
          </div>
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
                onClick={() => setExpanded((value) => !value)}
                className={label + ' flex w-full items-center justify-between interactive-surface hover:text-foreground'}
              >
                <span>All models ({sections.all.length})</span>
                <Icon icon={expanded ? ChevronDownGlyph : ChevronRightGlyph} size="xsm" color="secondary" />
              </button>
            )}
            {showAll && (
              <div role="listbox" aria-label="All models">
                {sections.all.map((model, index) => row(model, sections.recommended.length + index))}
              </div>
            )}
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
            className="flex h-7 w-full items-center gap-2 rounded-sm px-2 text-left type-caption text-foreground transition-colors duration-(--duration-fast) interactive-surface disabled:text-muted-foreground disabled:hover:bg-transparent"
          >
            <span aria-hidden="true" className="grid h-3.5 w-3.5 shrink-0 place-items-center rounded-sm border border-border-strong text-[10px] leading-none">{isDefault && <Icon icon={CheckGlyph} size="xsm" color="inherit" />}</span>
            Use as default for this canvas
          </button>
          {saveFailed && <p role="alert" className="px-2 pb-1 type-caption text-destructive">{SAVE_FAILED}</p>}
        </div>
      )}
    </div>
  );
}
