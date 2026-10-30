import { useEffect, useRef, useState } from 'react';

import { Icon } from '@astryxdesign/core/Icon';
import { ChevronDownGlyph } from '../../../../components/icons/index.js';
import type { HarnessModel } from '../../../../../../../packages/core/src/harness-host/protocol.js';
import {
  ModelEffortSelector,
  ModelPickerMenu,
  defaultModelEffort,
  modelEffortLabel,
  rememberHarnessModels,
  useRememberedHarnessModels,
} from '../../../conversations/public.js';
import { orchestrationKnownModels, orchestrationWorkerModels } from '../../../orchestration/public.js';

/** Unified compact model and effort selector for settings worker roles. */
export function ModelSelect({
  harnessId,
  value,
  effort,
  index,
  terminalOnly = false,
  onChange,
}: {
  harnessId: string;
  value: string | null;
  effort: string | null | undefined;
  index: number;
  terminalOnly?: boolean;
  onChange: (selection: { modelId: string | null; modelEffort: string | null }) => void;
}): React.JSX.Element {
  const rememberedModels = useRememberedHarnessModels(terminalOnly ? null : harnessId);
  const [liveModels, setLiveModels] = useState<HarnessModel[]>([]);
  const [knownModels, setKnownModels] = useState<HarnessModel[]>([]);
  const [menuOpen, setMenuOpen] = useState(false);
  const [view, setView] = useState<'effort' | 'models'>('effort');
  const triggerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let live = true;
    if (terminalOnly) {
      setLiveModels([]);
      setKnownModels([]);
      return () => {
        live = false;
      };
    }
    Promise.allSettled([orchestrationWorkerModels(harnessId), orchestrationKnownModels(harnessId)])
      .then(([catalog, known]) => {
        if (!live) return;
        if (catalog.status === 'fulfilled') {
          setLiveModels(catalog.value.models);
          if (catalog.value.models.length > 0) {
            rememberHarnessModels(harnessId, catalog.value.models);
          }
        } else {
          setLiveModels([]);
        }
        setKnownModels(known.status === 'fulfilled'
          ? known.value.map((model) => ({
            id: model.modelId,
            displayName: model.displayName,
            isDefault: false,
          }))
          : []);
      });
    return () => {
      live = false;
    };
  }, [harnessId, terminalOnly]);

  useEffect(() => {
    if (!menuOpen) return;
    const handleDocumentClick = (event: MouseEvent) => {
      if (triggerRef.current && !triggerRef.current.contains(event.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleDocumentClick);
    return () => document.removeEventListener('mousedown', handleDocumentClick);
  }, [menuOpen]);

  const models = liveModels.length > 0
    ? liveModels
    : rememberedModels.length > 0
      ? rememberedModels
      : knownModels;
  const hasValue = value != null && value.length > 0;
  const defaultModel = models.find((m) => m.isDefault) ?? models[0] ?? null;
  const effectiveModel = terminalOnly
    ? null
    : (models.find((model) => model.id === value) ?? (hasValue ? null : defaultModel));
  const hasEfforts = Boolean(effectiveModel?.efforts && effectiveModel.efforts.length > 0);
  const effectiveEffort = hasEfforts
    ? (effectiveModel?.efforts?.some((rung) => rung.id === effort)
      ? effort ?? null
      : defaultModelEffort(effectiveModel))
    : (effort ?? null);

  useEffect(() => {
    // An effort belongs to a concrete model. Repair earlier default-model
    // efforts once its catalog resolves, but leave an untouched default dynamic.
    if (terminalOnly || !effectiveModel || !hasEfforts) return;
    const modelId = value ?? (effort ? effectiveModel.id : null);
    if (!modelId || (modelId === value && effectiveEffort === (effort ?? null))) return;
    onChange({ modelId, modelEffort: effectiveEffort });
  }, [effort, effectiveEffort, effectiveModel, hasEfforts, onChange, terminalOnly, value]);

  const displayName = !hasValue
    ? 'Default model'
    : (effectiveModel?.displayName ?? value);
  const currentEffortRung = effectiveModel?.efforts?.find((r) => r.id === effectiveEffort);
  const currentEffortLabel = effectiveEffort
    ? (currentEffortRung ? modelEffortLabel(currentEffortRung.id) : modelEffortLabel(effectiveEffort))
    : null;

  const modelsWithCurrent = (hasValue && !models.some((m) => m.id === value))
    ? [{ id: value, displayName: value, isDefault: false }, ...models]
    : models;
  const modelsForMenu = modelsWithCurrent.length > 0
    ? modelsWithCurrent
    : [{ id: '', displayName: 'Default model', isDefault: true }];
  const effectiveModelId = value ?? defaultModel?.id ?? '';

  return (
    <div className="flex min-w-0 items-center rounded-sm border border-border bg-card pr-1 focus-within:border-border-strong">
      <div ref={triggerRef} className="relative min-w-0 flex-1">
        <button
          type="button"
          aria-label={`Model for agent ${index + 1}`}
          aria-haspopup="dialog"
          aria-expanded={menuOpen}
          disabled={terminalOnly}
          onClick={() => {
            if (menuOpen) {
              setMenuOpen(false);
            } else {
              setView(hasEfforts ? 'effort' : 'models');
              setMenuOpen(true);
            }
          }}
          className="flex h-7 w-full min-w-0 appearance-none items-center justify-between truncate rounded-sm bg-transparent px-2 pr-1.5 type-caption text-foreground outline-none transition-colors duration-(--duration-fast) interactive-surface disabled:cursor-default disabled:opacity-100"
        >
          <div className="flex min-w-0 items-center gap-1.5 truncate">
            <span className="truncate font-medium">{displayName}</span>
            {currentEffortLabel && (
              <span className="truncate text-muted-foreground">{currentEffortLabel}</span>
            )}
          </div>
          <span aria-hidden="true" className="ml-1 shrink-0 text-muted-foreground">
            <Icon icon={ChevronDownGlyph} size="xsm" color="inherit" />
          </span>
        </button>
        {menuOpen && !terminalOnly && (
          view === 'effort' && hasEfforts ? (
            <ModelEffortSelector
              efforts={effectiveModel?.efforts ?? []}
              effort={effectiveEffort}
              ariaLabel={`Model effort for agent ${index + 1}`}
              onEffortChange={(modelEffort) => onChange({ modelId: effectiveModel?.id ?? value, modelEffort })}
              modelName={displayName}
              defaultEffort={defaultModelEffort(effectiveModel)}
              open={true}
              onOpenChange={(open) => { if (!open) setMenuOpen(false); }}
              onOpenModels={() => setView('models')}
              placement="bottom"
            />
          ) : (
            <ModelPickerMenu
              effectiveModelId={effectiveModelId}
              modelsForMenu={modelsForMenu}
              modelsLoadFailed={false}
              modelsLoading={false}
              onModelChange={(modelId) => {
                const nextModel = models.find((m) => m.id === modelId) ?? null;
                const nextHasEfforts = Boolean(nextModel?.efforts && nextModel.efforts.length > 0);
                const nextEffort = nextHasEfforts
                  ? (nextModel?.efforts?.some((rung) => rung.id === effort)
                    ? (effort ?? null)
                    : defaultModelEffort(nextModel))
                  : null;
                const isDefaultModel = nextModel?.isDefault || modelId === defaultModel?.id;
                onChange({ modelId: isDefaultModel && !nextEffort ? null : (modelId || null), modelEffort: nextEffort });
                if (nextHasEfforts) {
                  setView('effort');
                } else {
                  setMenuOpen(false);
                }
              }}
              onPickerChange={() => setMenuOpen(false)}
              onBack={hasEfforts ? () => setView('effort') : undefined}
              placement="bottom"
            />
          )
        )}
      </div>
    </div>
  );
}
