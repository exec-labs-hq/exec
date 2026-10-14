import { Icon } from '@astryxdesign/core/Icon';

import { ChevronDownGlyph, EndGlyph, FolderGlyph, SearchGlyph } from '../../../../components/icons/index.js';
import type { RepositoryOption } from '../model/contracts.js';

interface ComposerRepositoryPickerProps {
  onOpenChange: (open: boolean) => void;
  onRepositoryChange?: (repositoryId: string | null) => void;
  onSearchChange: (search: string) => void;
  open: boolean;
  repositories: readonly RepositoryOption[];
  repositorySearch: string;
  selectedRepository: RepositoryOption | null;
  selectedRepositoryId: string | null;
}

/** View-only Project picker for Home composer setup. */
export function ComposerRepositoryPicker({
  onOpenChange,
  onRepositoryChange,
  onSearchChange,
  open,
  repositories,
  repositorySearch,
  selectedRepository,
  selectedRepositoryId,
}: ComposerRepositoryPickerProps) {
  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => onOpenChange(!open)}
        className="flex h-6 max-w-[168px] items-center gap-1 rounded-sm px-1.5 type-caption text-muted-foreground transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={selectedRepository ? `Selected Project: ${selectedRepository.name}` : 'Choose Project'}
        title={selectedRepository?.name ?? 'Choose Project'}
      >
        <Icon icon={FolderGlyph} size="xsm" color="inherit" />
        <span className="truncate">{selectedRepository?.name ?? 'Projects'}</span>
        <Icon icon={ChevronDownGlyph} size="xsm" color="secondary" />
      </button>
      {open && (
        <div role="listbox" aria-label="Choose Project" className="absolute bottom-[calc(100%+6px)] left-0 z-40 w-[280px] overflow-hidden rounded-card border border-border-strong bg-card p-1.5">
          <label className="mb-1 flex h-8 items-center gap-1.5 rounded-sm px-2 text-muted-foreground">
            <Icon icon={SearchGlyph} size="xsm" color="inherit" />
            <input
              value={repositorySearch}
              onChange={(event) => onSearchChange(event.target.value)}
              placeholder="Search Projects"
              className="min-w-0 flex-1 bg-transparent text-[12.5px] text-foreground outline-none placeholder:text-muted-foreground"
            />
          </label>
          <div className="max-h-[160px] overflow-y-auto py-0.5">
            {repositories.length === 0 ? (
              <p className="px-2 py-2 text-[12.5px] text-muted-foreground">No Projects found.</p>
            ) : repositories.map((repository) => {
              const selected = repository.id === selectedRepositoryId;
              return (
                <button
                  key={repository.id}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  onClick={() => {
                    onRepositoryChange?.(repository.id);
                    onOpenChange(false);
                    onSearchChange('');
                  }}
                  className="flex h-8 w-full items-center gap-2 rounded-sm px-2 text-left text-[12.5px] text-foreground transition-colors duration-(--duration-fast) interactive-surface"
                >
                  <Icon icon={FolderGlyph} size="xsm" color="secondary" />
                  <span className="min-w-0 flex-1 truncate">{repository.name}</span>
                  {selected && <span className="text-[14px] leading-none text-foreground">✓</span>}
                </button>
              );
            })}
          </div>
          {selectedRepository && (
            <div className="mt-1 border-t border-border pt-1">
              <button
                type="button"
                className="flex h-8 w-full items-center gap-2 rounded-sm px-2 text-left text-[12.5px] text-foreground transition-colors duration-(--duration-fast) interactive-surface"
                onClick={() => {
                  onRepositoryChange?.(null);
                  onOpenChange(false);
                  onSearchChange('');
                }}
              >
                <Icon icon={EndGlyph} size="xsm" color="inherit" />
                <span>Do not use a Project</span>
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
