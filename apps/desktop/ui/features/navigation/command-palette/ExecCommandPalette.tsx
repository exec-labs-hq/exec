import { CommandPalette, CommandPaletteInput } from '@astryxdesign/core/CommandPalette';
import { useMemo } from 'react';
import type { SidebarProps } from '../sidebar/model.js';
import { PaletteRow } from './components/PaletteRow.js';
import { buildPaletteItems } from './model/build-items.js';
import { createPaletteSource } from './model/source.js';
import type { PaletteAction, PaletteItem } from './model/types.js';

export interface ExecCommandPaletteProps extends Pick<SidebarProps, 'workspace' | 'taskState' | 'onNavigate' | 'onOpenTask' | 'onStartRepositoryWork'> {
  isOpen: boolean;
  onOpenChange: (isOpen: boolean) => void;
}

const renderItem = (item: PaletteItem): React.JSX.Element => <PaletteRow item={item} />;

/** Console search: jump to recent work, tasks, worktrees, projects, and pages from one ranked list. */
export function ExecCommandPalette({
  isOpen,
  onOpenChange,
  onNavigate,
  onOpenTask,
  onStartRepositoryWork,
  taskState,
  workspace,
}: ExecCommandPaletteProps): React.JSX.Element {
  const items = useMemo(
    () => buildPaletteItems({ workspace, tasks: taskState.tasks }),
    [workspace, taskState.tasks],
  );
  const source = useMemo(() => createPaletteSource(items), [items]);
  const actions = useMemo(() => new Map(items.map((item) => [item.id, item.auxiliaryData.action])), [items]);

  const run = (action: PaletteAction): void => {
    if (action.type === 'navigate') onNavigate(action.target);
    else if (action.type === 'open-task') onOpenTask(action.conversationId);
    else onStartRepositoryWork(action.repositoryId);
  };

  return (
    <CommandPalette<PaletteItem>
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      searchSource={source}
      label="Search"
      width={600}
      maxHeight={520}
      input={<CommandPaletteInput placeholder="Search tasks, worktrees, projects, and pages" />}
      renderItem={renderItem}
      emptySearchText="No matching tasks, worktrees, projects, or pages"
      emptyBootstrapText="Nothing to show yet"
      onKeyDownCapture={(event) => {
        // Options use aria-activedescendant; the combobox is the palette's tab stop.
        if (event.key !== 'Tab') return;
        event.preventDefault();
        event.currentTarget.querySelector<HTMLInputElement>('[role="combobox"]')?.focus();
      }}
      onValueChange={(id) => {
        const action = actions.get(id);
        if (action) run(action);
      }}
    />
  );
}
