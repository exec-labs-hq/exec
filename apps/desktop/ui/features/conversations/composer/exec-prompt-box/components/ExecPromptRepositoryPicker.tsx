import { Icon } from '@astryxdesign/core/Icon';
import {
  ChevronRightGlyph,
  EndGlyph,
  FolderGlyph,
  NewGlyph,
  SearchGlyph,
} from '../../../../../components/icons/index.js';
import type { ExecPromptBoxController } from '../hooks/useExecPromptBoxController.js';

type RepositoryPickerController = Pick<ExecPromptBoxController,
  | 'filteredRepositories'
  | 'onCreateRepository'
  | 'onRepositoryChange'
  | 'repositoryOptions'
  | 'repositoryPickerOpen'
  | 'repositorySearch'
  | 'selectedRepository'
  | 'selectedRepositoryId'
  | 'setRepositoryPickerOpen'
  | 'setRepositorySearch'
>;

/** The Home repository target picker, including search and target clearing. */
export function ExecPromptRepositoryPicker(controller: RepositoryPickerController): React.JSX.Element {
  const {
    filteredRepositories,
    onCreateRepository,
    onRepositoryChange,
    repositoryOptions,
    repositoryPickerOpen,
    repositorySearch,
    selectedRepository,
    selectedRepositoryId,
    setRepositoryPickerOpen,
    setRepositorySearch,
  } = controller;

  return (
    <div className="relative">
      <div className="group/repository-pill relative flex h-[26px] max-w-[168px] rounded-sm border border-border bg-muted/55 text-[11.5px] font-medium text-muted-foreground transition-colors duration-(--duration-fast) hover:border-border-strong hover:bg-muted hover:text-foreground focus-within:border-border-strong">
        <button
          type="button"
          className={'flex min-w-0 flex-1 items-center gap-1.5 px-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/70 ' + (selectedRepository ? 'pr-7' : '')}
          aria-haspopup="listbox"
          aria-expanded={repositoryPickerOpen}
          onClick={() => setRepositoryPickerOpen((open) => !open)}
        >
          <Icon icon={FolderGlyph} size="xsm" color="inherit" />
          <span className="truncate">{selectedRepository?.name ?? 'Choose repository'}</span>
        </button>
        {selectedRepository ? (
          <button
            type="button"
            aria-label={`Remove ${selectedRepository.name} repository`}
            className="absolute inset-y-0 right-0 flex w-7 items-center justify-center rounded-r-sm text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-background hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
            onClick={() => {
              onRepositoryChange?.(null);
              setRepositoryPickerOpen(false);
              setRepositorySearch('');
            }}
          >
            <Icon icon={EndGlyph} size="xsm" color="inherit" />
          </button>
        ) : null}
      </div>

      {repositoryPickerOpen && (
        <div
          role="listbox"
          aria-label="Choose repository"
          className="absolute bottom-[calc(100%+7px)] left-0 z-50 w-[280px] overflow-hidden rounded-card border border-border-strong bg-card/98 p-1.5 backdrop-blur-xl"
        >
          <label className="mb-1 flex h-8 items-center gap-1.5 rounded-sm px-2 text-muted-foreground">
            <Icon icon={SearchGlyph} size="xsm" color="inherit" />
            <input
              value={repositorySearch}
              onChange={(event) => setRepositorySearch(event.target.value)}
              placeholder="Search Projects"
              className="min-w-0 flex-1 bg-transparent text-[12.5px] text-foreground outline-none placeholder:text-muted-foreground"
            />
          </label>
          <div className="max-h-[160px] overflow-y-auto py-0.5">
            {filteredRepositories.length === 0 ? (
              <p className="px-2 py-2 text-[12.5px] text-muted-foreground">
                {repositoryOptions.length === 0 ? 'No Project exists.' : 'No Projects found.'}
              </p>
            ) : filteredRepositories.map((repository) => {
              const selected = repository.id === selectedRepositoryId;
              return (
                <button
                  key={repository.id}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  onClick={() => {
                    onRepositoryChange?.(repository.id);
                    setRepositoryPickerOpen(false);
                    setRepositorySearch('');
                  }}
                  className="flex h-8 w-full items-center gap-2 rounded-sm px-2 text-left text-[12.5px] text-foreground transition-colors duration-(--duration-fast) hover:bg-muted"
                >
                  <Icon icon={FolderGlyph} size="xsm" color="secondary" />
                  <span className="min-w-0 flex-1 truncate">{repository.name}</span>
                  {selected && <span className="text-[14px] leading-none text-foreground">✓</span>}
                </button>
              );
            })}
          </div>
          <div className="mt-1 border-t border-border pt-1">
            <button
              type="button"
              className="flex h-8 w-full items-center gap-2 rounded-sm px-2 text-left text-[12.5px] text-foreground transition-colors duration-(--duration-fast) hover:bg-muted"
              onClick={() => {
                setRepositoryPickerOpen(false);
                onCreateRepository?.();
              }}
            >
              <Icon icon={NewGlyph} size="xsm" color="inherit" />
              <span className="min-w-0 flex-1 truncate">New repository</span>
              <Icon icon={ChevronRightGlyph} size="xsm" color="secondary" />
            </button>
            {selectedRepository && (
              <button
                type="button"
                className="mt-1 flex h-8 w-full items-center gap-2 rounded-sm px-2 text-left text-[12.5px] text-foreground transition-colors duration-(--duration-fast) hover:bg-muted"
                onClick={() => {
                  onRepositoryChange?.(null);
                  setRepositoryPickerOpen(false);
                  setRepositorySearch('');
                }}
              >
                <Icon icon={EndGlyph} size="xsm" color="inherit" />
                <span>Don’t work in this repository</span>
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
