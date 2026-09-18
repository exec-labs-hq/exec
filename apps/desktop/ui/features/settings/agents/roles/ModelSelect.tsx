import { useEffect, useState } from 'react';

import { Icon } from '@astryxdesign/core/Icon';
import { ChevronDownGlyph } from '../../../../components/icons/index.js';
import type { HarnessModel } from '../../../../../../../packages/core/src/harness-host/protocol.js';
import { ModelEffortSelector, defaultModelEffort, useRememberedHarnessModels } from '../../../conversations/public.js';
import { orchestrationKnownModels, orchestrationWorkerModels } from '../../../orchestration/public.js';

/** One compact model picker. Reasoning effort remains owned by the composer. */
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
        setLiveModels(catalog.status === 'fulfilled' ? catalog.value.models : []);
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
  const models = liveModels.length > 0
    ? liveModels
    : rememberedModels.length > 0
      ? rememberedModels
      : knownModels;
  const hasValue = value != null && value.length > 0;
  const selected = terminalOnly ? null : models.find((model) => model.id === value) ?? null;
  const effectiveEffort = selected?.efforts?.some((rung) => rung.id === effort)
    ? effort ?? null
    : defaultModelEffort(selected);
  useEffect(() => {
    if (terminalOnly || !value || !selected || effectiveEffort === (effort ?? null)) return;
    onChange({ modelId: value, modelEffort: effectiveEffort });
  }, [effort, effectiveEffort, onChange, selected, terminalOnly, value]);
  return (
    <div className="flex min-w-0 items-center rounded-sm border border-border bg-card pr-1 focus-within:border-border-strong">
      <div className="relative min-w-0 flex-1">
        <select
          aria-label={`Model for agent ${index + 1}`}
          value={terminalOnly ? '' : value ?? ''}
          disabled={terminalOnly}
          onChange={(event) => onChange({ modelId: event.target.value || null, modelEffort: null })}
          className="h-7 w-full min-w-0 appearance-none truncate bg-transparent px-2 pr-6 type-caption text-foreground outline-none disabled:cursor-default disabled:opacity-100"
        >
          <option value="">Default model</option>
          {models.map((model) => <option key={model.id} value={model.id}>{model.displayName}</option>)}
          {hasValue && !selected && <option value={value}>{value}</option>}
        </select>
        <span aria-hidden="true" className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground"><Icon icon={ChevronDownGlyph} size="xsm" color="inherit" /></span>
      </div>
      {!terminalOnly && <ModelEffortSelector efforts={selected?.efforts ?? []} effort={effectiveEffort} ariaLabel={`Model effort for agent ${index + 1}`} onEffortChange={(modelEffort) => onChange({ modelId: value, modelEffort })} />}
    </div>
  );
}
