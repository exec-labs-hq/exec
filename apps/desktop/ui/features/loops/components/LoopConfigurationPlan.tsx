import { Button } from '@astryxdesign/core/Button';
import { planLaneTitle } from '../../plans/public.js';
import { defaultLoopSettings } from '../model/contracts.js';
import type { LoopDraft } from '../model/loop-configuration.js';
import type { useLoopConfigurationOptions } from '../runtime/useLoopConfigurationOptions.js';
import { Panel, PanelRow } from './LoopSurfaceCards.js';

export function LoopConfigurationPlan({draft, options, onUpdate}: {draft: LoopDraft; options: ReturnType<typeof useLoopConfigurationOptions>; onUpdate: (patch: Partial<LoopDraft>) => void}): React.JSX.Element {
  const settings = draft.settings ?? defaultLoopSettings();
  const policy = draft.planRef ? 'existing' : settings.planPolicy;
  return <Panel title="Plan" hint="A plan is the Loop's memory. It keeps each Run on track.">
    <PanelRow label="Plan" control={<select aria-label="Plan" className="h-8 rounded-sm border border-border bg-card px-2 text-[12px] text-foreground" value={policy} onChange={(event) => {
      const policy = event.target.value;
      onUpdate({settings: {...settings, planPolicy: policy === 'agent' ? 'agent' : 'none'}, planRef: policy === 'existing' ? options.plans[0]?.folder ?? null : null});
    }}>
      <option value="agent">Agent writes one first</option>
      <option value="existing" disabled={options.plans.length === 0}>Use an existing plan</option>
      <option value="none">No plan</option>
    </select>} />
    {policy === 'existing' && <PanelRow label="Existing plan" control={<select aria-label="Existing plan" value={draft.planRef ?? ''} className="h-8 max-w-64 rounded-sm border border-border bg-card px-2 text-[12px] text-foreground" onChange={(event) => onUpdate({planRef: event.target.value})}>
      {draft.planRef && !options.plans.some((item) => item.folder === draft.planRef) && <option value={draft.planRef}>{draft.planRef} (unavailable)</option>}
      {options.plans.map((item) => <option key={item.folder} value={item.folder}>{item.id} {item.title} ({planLaneTitle(item.lane)})</option>)}
    </select>} />}
    {options.planError && <div role="alert" className="px-3.5 pb-3 text-[12px] text-destructive">{options.planError}<Button label="Try again" size="sm" variant="secondary" onClick={options.retryPlans} /></div>}
    <p className="px-3.5 pb-3 text-[12px] text-muted-foreground">{options.planLoading ? 'Loading plans...' : options.planError ? '' : (policy === 'none' ? 'The agent works without a checklist. Best for short, single-step goals.' : options.plans.length === 0 ? 'No plans in this Project yet.' : '')}</p>
  </Panel>;
}
