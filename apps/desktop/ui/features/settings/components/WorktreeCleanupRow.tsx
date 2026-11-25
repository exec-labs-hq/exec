import { WORKTREE_CLEANUP_INTERVALS } from '../../../platform/tauri/worktree-cleanup.js';
import { useWorktreeCleanup } from '../hooks/useWorktreeCleanup.js';
import { SettingsButton, SettingsRow, SettingsSelect, SettingsStatus } from '../primitives/public.js';

export function WorktreeCleanupRow(): React.JSX.Element {
  const { state, load, save } = useWorktreeCleanup();
  let control: React.ReactNode;
  if (state.kind === 'unavailable') {
    control = <SettingsButton label="Try again" onClick={() => void load()} />;
  } else if (state.kind === 'ready' || state.kind === 'saving') {
    control = (
      <div aria-busy={state.kind === 'saving'}>
        <SettingsSelect
          ariaLabel="Worktree cleanup"
          value={state.days === null ? 'off' : String(state.days)}
          disabled={state.kind === 'saving'}
          onChange={(value) => {
            const days = value === 'off' ? null : WORKTREE_CLEANUP_INTERVALS.find((option) => String(option) === value);
            if (days !== undefined) void save(days);
          }}
        >
          <option value="off">Off</option>
          {WORKTREE_CLEANUP_INTERVALS.map((days) => <option key={days} value={days}>After {days} days</option>)}
        </SettingsSelect>
      </div>
    );
  } else {
    control = <span role="status"><SettingsStatus label="Loading" tone="neutral" /></span>;
  }

  return (
    <SettingsRow
      title="Worktree cleanup"
      description="Archive clean, inactive Exec worktrees after you quit. Restore them from Settings > Archive."
      control={control}
    />
  );
}
