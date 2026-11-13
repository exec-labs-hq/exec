import { Selector } from '@astryxdesign/core/Selector';
import { defaultLoopSettings } from '../model/contracts.js';
import { budgetChoices, budgetMaximum, type LoopDraft } from '../model/loop-configuration.js';
import { formatDuration } from '../model/loop-time-formatters.js';
import { Panel, PanelRow } from './LoopSurfaceCards.js';

export function LoopConfigurationPolicy({draft, onUpdate, section}: {section?: 'budget' | 'worktree'; draft: LoopDraft; onUpdate: (patch: Partial<LoopDraft>) => void}): React.JSX.Element {
  const settings = draft.settings ?? defaultLoopSettings();
  return <>
    {section !== 'worktree' && <Panel title="Budget" hint="The whole pursuit must finish inside this time, so the next time always starts on a free Loop.">
      <PanelRow label="Time limit" hint={budgetMaximum(draft) >= 60 ? `Up to ${formatDuration(budgetMaximum(draft))} with these times.` : 'Space scheduled times at least 15 minutes apart.'} control={<div className="quiet-selector w-[160px]"><Selector label="Time limit per pursuit" isLabelHidden size="sm" value={String(draft.timeLimitSeconds)} onChange={(value) => onUpdate({timeLimitSeconds: Number(value)})} options={budgetChoices(draft).map((seconds) => ({value: String(seconds), label: formatDuration(seconds)}))} /></div>} />
      <PanelRow label="Runs" control={<span className="text-[12px] text-foreground">Up to 100 per pursuit</span>} />
    </Panel>}
    {section !== 'budget' && <Panel title="Work tree">
      <PanelRow label="Runs on" control={<span className="text-[12px] text-foreground">This computer</span>} />
      <div className="px-3.5 py-3"><label className="flex items-center gap-2 text-[12px] text-foreground"><input type="checkbox" checked={settings.deleteWorkspaceOnAchieved} onChange={(event) => onUpdate({settings: {...settings, deleteWorkspaceOnAchieved: event.target.checked}})} className="accent-primary" />Delete this work tree after the goal is achieved</label><p className="mt-1 text-[11.5px] text-muted-foreground">Archived safely and restorable. Kept if you turn this off, and shown in the sidebar with a Loop icon.</p></div>
    </Panel>}
  </>;
}
