import { Button } from '@astryxdesign/core/Button';
import { AgentModelConfigRow, formatHarnessName } from '../../agents/public.js';
import type { LoopDraft } from '../model/loop-configuration.js';
import { defaultLoopSettings } from '../model/contracts.js';
import type { useLoopConfigurationOptions } from '../runtime/useLoopConfigurationOptions.js';
import { Panel, PanelRow } from './LoopSurfaceCards.js';

export function LoopConfigurationAgent({draft, options, onUpdate}: {draft: LoopDraft; options: ReturnType<typeof useLoopConfigurationOptions>; onUpdate: (patch: Partial<LoopDraft>) => void}): React.JSX.Element {
  const settings = draft.settings ?? defaultLoopSettings();
  const selected = options.eligible.find((item) => item.harnessId === settings.harnessId);
  const model = options.models.find((item) => item.id === settings.modelId);
  const efforts = model?.efforts ?? [];
  return <Panel title="Agent" hint="Every pursuit starts a session on exactly this agent. Only agents that can report back to Exec are listed.">
    <PanelRow label="Agent" control={<select aria-label="Agent" className="h-8 rounded-sm border border-border bg-card px-2 text-[12px] text-foreground" value={settings.harnessId ?? ''} onChange={(event) => onUpdate({settings: {...settings, harnessId: event.target.value || null, modelId: null, effort: null}})}>
      <option value="">{options.inventoryStatus === 'loading' ? 'Loading agents...' : 'Choose an agent'}</option>
      {settings.harnessId && !selected && <option value={settings.harnessId}>{formatHarnessName(settings.harnessId)} (unavailable)</option>}
      {options.eligible.map((item) => <option key={item.harnessId} value={item.harnessId}>{item.displayName}</option>)}
    </select>} />
    {options.eligible.length === 0 && options.inventoryStatus !== 'loading' && <p className="px-3.5 pb-3 text-[12px] text-muted-foreground">Connect a supported coding agent in Settings.</p>}
    {settings.harnessId && <AgentModelConfigRow agent={{kind: 'managed'}} models={options.models} loading={options.modelLoading} selectedModelId={settings.modelId} efforts={efforts} selectedEffort={settings.effort} onSelectModel={(modelId) => onUpdate({settings: {...settings, modelId, effort: null}})} onSelectEffort={(effort) => onUpdate({settings: {...settings, effort: effort || null}})} />}
    {options.modelError && <p role="alert" className="px-3.5 py-2 text-[12px] text-destructive">{options.modelError}<Button label="Try again" size="sm" variant="secondary" onClick={options.retryModels} /></p>}
  </Panel>;
}
