import type { PlanWorkContext, PlanWorkState } from './projector.js';

/** The compact task-state copy shared by the Canvas and Plan inspector. */
export function planWorkStatePhrase(context: PlanWorkContext): string {
  switch (context.state as PlanWorkState) {
    case 'preparing': return 'getting ready';
    case 'working': return 'working';
    case 'waiting': return 'needs your input';
    case 'idle': return 'idle';
    case 'blocked': return 'blocked';
    case 'stopped': return 'stopped';
  }
}
