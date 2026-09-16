import { Icon } from '@astryxdesign/core/Icon';
import { useUser } from '@clerk/react';
import { useCallback, useRef, useState } from 'react';
import type { PlanPriority, RemotePlan } from '../model/contracts.js';
import { useCadence } from '../provider/CadenceContext.js';
import { WorkspacePopoverMenu, type WorkspaceMenuPosition } from '../../workspace/components/WorkspacePopoverMenu.js';
import { CheckGlyph } from '../../../components/icons/index.js';
import { PLAN_PRIORITY_ORDER, planPriorityLabel } from './model/card-data.js';
import { PlanPriorityGlyph } from './PlanBoardGlyphs.js';

const PRIORITY_MENU_WIDTH = 176;

export function PlanPriorityPicker({ plan, readOnly = false }: { plan: RemotePlan; readOnly?: boolean }): React.JSX.Element {
  const { setPlanPriority } = useCadence();
  const { user, isLoaded } = useUser();
  const trigger = useRef<HTMLButtonElement | null>(null);
  const [menu, setMenu] = useState<WorkspaceMenuPosition | null>(null);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const currentPriority: PlanPriority = plan.priority ?? 'none';
  const label = planPriorityLabel(currentPriority);
  const canSetPriority = !readOnly && isLoaded && user?.id === plan.ownerUserId;
  const choosePriority = useCallback(async (priority: PlanPriority): Promise<void> => {
    if (priority === currentPriority) {
      setMenu(null);
      return;
    }
    setFailed(false);
    setPending(true);
    try {
      await setPlanPriority(plan.id, priority, plan.version);
      setMenu(null);
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
    }
  }, [currentPriority, plan.id, plan.version, setPlanPriority]);
  if (!canSetPriority) return <span aria-label={`Priority: ${label}`} title={label} role="img" className="flex size-5 items-center justify-center"><PlanPriorityGlyph priority={currentPriority} size="sm" /></span>;
  return <>
    <button ref={trigger} type="button" title={label} aria-haspopup="menu" aria-expanded={menu !== null}
      aria-label={`Priority: ${label}. Change priority`} onClick={() => {
        const rect = trigger.current?.getBoundingClientRect();
        if (!rect) return;
        setFailed(false);
        setMenu((current) => current ? null : { x: rect.left - 9, y: rect.bottom + 6 });
      }}
      className="flex size-5 items-center justify-center rounded-sm outline-none transition-colors duration-(--duration-fast) hover:bg-muted focus-visible:bg-muted focus-visible:ring-2 focus-visible:ring-ring/70">
      <PlanPriorityGlyph priority={currentPriority} size="sm" />
    </button>
    <WorkspacePopoverMenu target={menu} width={PRIORITY_MENU_WIDTH} ariaLabel="Set plan priority" trigger={() => trigger.current} onDismiss={() => setMenu(null)}>
      {PLAN_PRIORITY_ORDER.map((priority) => {
        const selected = priority === currentPriority;
        return <button key={priority} type="button" role="menuitemradio" aria-checked={selected}
          aria-label={`Set priority to ${planPriorityLabel(priority)}`} disabled={pending} onClick={() => void choosePriority(priority)}
          className="flex h-8 w-full items-center gap-2 rounded-sm px-2 text-left type-caption text-foreground outline-none transition-colors duration-(--duration-fast) hover:bg-muted focus-visible:bg-muted disabled:cursor-wait disabled:opacity-60">
          <span className="flex size-4 shrink-0 items-center justify-center"><PlanPriorityGlyph priority={priority} size="sm" /></span>
          <span className="min-w-0 flex-1 truncate">{planPriorityLabel(priority)}</span>
          {selected && <span className="text-muted-foreground"><Icon icon={CheckGlyph} size="xsm" color="inherit" /></span>}
        </button>;
      })}
      {failed && <p role="status" className="px-2 pb-0.5 pt-1 type-hint normal-case tracking-normal text-danger">Couldn't update priority. Try again.</p>}
    </WorkspacePopoverMenu>
  </>;
}
