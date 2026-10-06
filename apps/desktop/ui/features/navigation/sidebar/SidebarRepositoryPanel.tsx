import { Icon } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import { FolderPlus } from 'lucide-react';
import { ChevronDownGlyph, ChevronRightGlyph } from '../../../components/icons/index.js';
import { RepositoryMenu } from '../../projects/public.js';
import type { RunView } from '../../orchestration/model/contracts.js';
import type { Thread, Workspace } from '../../../entities/workspace/model/workspace.js';
import { COLLAPSED_COUNT, PANEL_HEADER, PANEL_SECTION, type RepositoryAction, type SidebarPanels, type SidebarProps } from './model.js';
import { SidebarEmptyActionSlot } from './SidebarEmptyActionSlot.js';
import { SidebarRepositoryGroup } from './SidebarRepositoryGroup.js';

export function SidebarRepositoryPanel({
  activeThreadId,
  onDeleteRepository,
  onOpenLoopRun,
  onOpenOrchestrationConversation,
  onOpenSearch: _onOpenSearch,
  onRepositoryAction,
  onRemoveThread,
  openRepositoryTarget,
  orchestrationAgents,
  orchestrationRuns,
  panels,
  repositoryMenuAnchor,
  repositoryMenuOpen,
  setPanels,
  setRepositoryMenuOpen,
  startRepositoryWork: _startRepositoryWork,
  workspace,
}: Pick<SidebarProps, 'activeThreadId' | 'onDeleteRepository' | 'onOpenLoopRun' | 'onOpenOrchestrationConversation' | 'onRepositoryAction' | 'onRemoveThread' | 'workspace'> & {
  onOpenSearch?: () => void;
  openRepositoryTarget: (target: string) => void;
  orchestrationAgents: Map<string, string[]>;
  orchestrationRuns: Map<string, RunView>;
  panels: SidebarPanels;
  repositoryMenuAnchor: React.RefObject<HTMLButtonElement | null>;
  repositoryMenuOpen: boolean;
  setPanels: React.Dispatch<React.SetStateAction<SidebarPanels>>;
  setRepositoryMenuOpen: React.Dispatch<React.SetStateAction<boolean>>;
  startRepositoryWork: (repositoryId: string) => void;
}): React.JSX.Element {
  const threadsFor = (repositoryId: string): Thread[] => workspace.threads
    .filter((thread) => thread.repositoryId === repositoryId)
    .sort((left, right) => right.lastActive - left.lastActive);

  return (
    <section className={`${PANEL_SECTION} ${panels.repositoriesCollapsed ? 'max-h-7 min-h-7 grow-0 shrink-0 basis-auto grid-rows-[auto_0fr]' : 'max-h-full min-h-[92px] grow basis-0 grid-rows-[auto_1fr]'}`}>
      <div className="relative mb-1 flex h-6 items-center gap-1">
        <button
          type="button"
          className={`${PANEL_HEADER} flex-1`}
          aria-expanded={!panels.repositoriesCollapsed}
          aria-controls="sidebar-repositories"
          onClick={() => setPanels((current) => current.repositoriesCollapsed
            ? { repositoriesCollapsed: false, tasksCollapsed: true }
            : { ...current, repositoriesCollapsed: true })}
        >
          <Icon icon={panels.repositoriesCollapsed ? ChevronRightGlyph : ChevronDownGlyph} size="xsm" color="inherit" />
          <span className="truncate">Projects</span>
          {panels.repositoriesCollapsed && <span className={COLLAPSED_COUNT}>{workspace.repositories.length}</span>}
        </button>

        <Tooltip content="Add Project" hasHoverIndication={false}>
          <button
            ref={repositoryMenuAnchor}
            className="flex h-6 w-6 items-center justify-center rounded-sm text-muted-foreground outline-none transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground focus-visible:bg-muted focus-visible:text-foreground"
            aria-label="Add Project"
            aria-haspopup="menu"
            aria-expanded={repositoryMenuOpen}
            onClick={() => setRepositoryMenuOpen((value) => !value)}
          >
            <FolderPlus className="size-3.5" />
          </button>
        </Tooltip>
      </div>

        <RepositoryMenu
          open={repositoryMenuOpen}
          anchorRef={repositoryMenuAnchor}
          onClose={() => setRepositoryMenuOpen(false)}
          onSelect={(action: RepositoryAction) => { setRepositoryMenuOpen(false); onRepositoryAction(action); }}
        />

      <div className={'min-h-0 overflow-hidden transition-opacity duration-(--duration-wake) ' + (panels.repositoriesCollapsed ? 'opacity-0' : 'opacity-100')}>
        <div id="sidebar-repositories" aria-hidden={panels.repositoriesCollapsed} inert={panels.repositoriesCollapsed} className="h-full min-h-0 overflow-x-hidden overflow-y-auto pb-1">
          {workspace.repositories.length === 0 ? (
            <div className="mt-1 px-1.5">
              <SidebarEmptyActionSlot
                title="New Project"
                description="Add a project to start"
                ariaLabel="Create Project"
                onClick={() => setRepositoryMenuOpen((value) => !value)}
              />
            </div>
          ) : (
            workspace.repositories.map((repository) => (
              <SidebarRepositoryGroup
                key={repository.id}
                repository={repository}
                threads={threadsFor(repository.id)}
                activeThreadId={activeThreadId}
                onNavigate={openRepositoryTarget}
                onCreateThread={() => _startRepositoryWork(repository.id)}
                onRemoveThread={onRemoveThread}
                onDeleteRepository={() => onDeleteRepository(repository.id)}
                orchestrationRuns={orchestrationRuns}
                orchestrationAgents={orchestrationAgents}
                onOpenLoopRun={onOpenLoopRun}
                onOpenOrchestrationConversation={onOpenOrchestrationConversation}
              />
            ))
          )}
        </div>
      </div>
    </section>
  );
}
