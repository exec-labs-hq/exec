import { SettingsSegmented } from '../../primitives/public.js';
import { INTENT_OPTIONS, ON_OFF } from './model.js';

interface RoleRulesProps {
  mutates: boolean;
  planner: boolean;
  onMutates: (value: boolean) => void;
  onPlanner: (value: boolean) => void;
}

/** The worker's scheduling and mutation intent controls. */
export function RoleRules({ mutates, planner, onMutates, onPlanner }: RoleRulesProps): React.JSX.Element {
  return (
    <div className="grid gap-2">
      <span className="type-hint normal-case tracking-normal text-muted-foreground">Rules</span>
      <div className="flex items-center justify-between gap-3">
        <span className="min-w-0">
          <span className="block type-caption text-foreground">What this worker does</span>
          <span className="block type-hint normal-case tracking-normal text-muted-foreground">A reader runs alongside others; a file-changer takes the worktree lock.</span>
        </span>
        <SettingsSegmented
          ariaLabel="What this worker does"
          value={mutates ? 'write' : 'read'}
          options={INTENT_OPTIONS}
          onChange={(value) => onMutates(value === 'write')}
        />
      </div>
      <div className="flex items-center justify-between gap-3">
        <span className="min-w-0">
          <span className="block type-caption text-foreground">Plans before others act</span>
          <span className="block type-hint normal-case tracking-normal text-muted-foreground">A planner drafts the approach that file-changing work waits on.</span>
        </span>
        <SettingsSegmented
          ariaLabel="Plans before others act"
          value={planner ? 'on' : 'off'}
          options={ON_OFF}
          onChange={(value) => onPlanner(value === 'on')}
        />
      </div>
    </div>
  );
}
