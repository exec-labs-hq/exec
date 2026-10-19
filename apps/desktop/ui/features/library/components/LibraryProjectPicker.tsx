import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { CheckGlyph, ChevronDownGlyph, FolderGlyph } from '../../../components/icons/index.js';
import type { LibraryLocation } from '../model/types.js';

export interface LibraryProjectOption {
  id: string | null;
  name: string;
  detail: string | null;
}

function buildProjectOptions(
  locations: readonly LibraryLocation[],
  selectedRepositoryId: string | null,
): LibraryProjectOption[] {
  const byRepo = new Map<string, LibraryLocation>();
  for (const location of locations) {
    if (!byRepo.has(location.repositoryId)) byRepo.set(location.repositoryId, location);
  }
  const uniqueRepos = [...byRepo.values()];
  const options: LibraryProjectOption[] = [{ id: null, name: 'All projects', detail: null }];
  if (selectedRepositoryId && !byRepo.has(selectedRepositoryId)) {
    options.push({ id: selectedRepositoryId, name: 'Selected project', detail: null });
  }
  for (const repo of uniqueRepos) {
    const duplicates = uniqueRepos.filter(
      peer => peer.repositoryName.toLocaleLowerCase() === repo.repositoryName.toLocaleLowerCase(),
    );
    const segments = repo.path.replaceAll('\\', '/').split('/').filter(Boolean);
    const detail = duplicates.length > 1 ? segments.slice(-2).join('/') || repo.path : null;
    options.push({ id: repo.repositoryId, name: repo.repositoryName, detail });
  }
  return options;
}

export function LibraryProjectPicker({
  locations,
  repositoryId,
  onChange,
}: {
  locations: readonly LibraryLocation[];
  repositoryId: string | null;
  onChange: (repositoryId: string | null) => void;
}): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const listboxRef = useRef<HTMLDivElement>(null);
  const listboxId = useId();

  const options = buildProjectOptions(locations, repositoryId);
  const showSearch = options.length > 6;
  const query = search.trim().toLocaleLowerCase();
  const visibleOptions = query
    ? options.filter(opt => opt.id === null || `${opt.name} ${opt.detail ?? ''}`.toLocaleLowerCase().includes(query))
    : options;
  const selectedOption = options.find(opt => opt.id === repositoryId) ?? options[0]!;

  useEffect(() => {
    if (!open) return;
    (showSearch ? searchRef.current : listboxRef.current)?.focus();
    const closeOnOutside = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', closeOnOutside);
    return () => document.removeEventListener('pointerdown', closeOnOutside);
  }, [open, showSearch]);

  useEffect(() => {
    if (!open) return;
    document.getElementById(`${listboxId}-option-${activeIndex}`)?.scrollIntoView?.({ block: 'nearest' });
  }, [activeIndex, listboxId, open]);

  const close = (restoreFocus: boolean) => {
    setOpen(false);
    setSearch('');
    if (restoreFocus) triggerRef.current?.focus();
  };

  const choose = (nextId: string | null) => {
    onChange(nextId);
    close(true);
  };

  const openMenu = () => {
    setSearch('');
    setActiveIndex(Math.max(0, options.findIndex(opt => opt.id === repositoryId)));
    setOpen(true);
  };

  const onMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const active = visibleOptions[activeIndex];
    if (event.key === 'Escape') {
      event.preventDefault();
      close(true);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (visibleOptions.length === 0) return;
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setActiveIndex(index => (index + step + visibleOptions.length) % visibleOptions.length);
    } else if (event.key === 'Enter' && active) {
      event.preventDefault();
      choose(active.id);
    }
  };

  const labelText = selectedOption.detail ? `${selectedOption.name} - ${selectedOption.detail}` : selectedOption.name;
  const activeOptionId = visibleOptions[activeIndex] ? `${listboxId}-option-${activeIndex}` : undefined;

  return (
    <div ref={rootRef} className="relative inline-flex min-w-0 items-center">
      <button
        ref={triggerRef}
        type="button"
        aria-label={`Project: ${labelText}`}
        title={labelText}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => (open ? close(false) : openMenu())}
        onKeyDown={event => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            openMenu();
          }
        }}
        className="flex h-7 shrink-0 min-w-0 max-w-60 items-center gap-1.5 rounded-sm border border-border bg-card px-2.5 type-button text-foreground outline-none transition-colors duration-(--duration-fast) interactive-surface hover:border-border-strong focus-visible:ring-2 focus-visible:ring-ring"
      >
        <Icon icon={FolderGlyph} size="xsm" color="inherit" />
        <span className="max-w-36 truncate sm:max-w-44">{selectedOption.name}</span>
        {selectedOption.detail && <span className="max-w-28 truncate font-normal text-muted-foreground">{selectedOption.detail}</span>}
        <Icon icon={ChevronDownGlyph} size="xsm" color="secondary" />
      </button>
      {open && (
        <div
          onKeyDown={onMenuKeyDown}
          className="absolute left-0 top-full z-40 mt-1 w-64 max-w-[calc(100vw-2rem)] rounded-card border border-border-strong bg-card p-1.5 shadow-floating"
        >
          {showSearch && (
            <input
              ref={searchRef}
              type="search"
              role="combobox"
              aria-expanded={open}
              aria-controls={listboxId}
              aria-activedescendant={activeOptionId}
              aria-label="Search projects"
              value={search}
              onChange={event => {
                setSearch(event.target.value);
                setActiveIndex(0);
              }}
              placeholder="Search projects..."
              className="mb-1 h-8 w-full rounded-sm border border-border bg-background px-2.5 type-caption text-foreground outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
            />
          )}
          <div
            ref={listboxRef}
            id={listboxId}
            role="listbox"
            aria-label="Library project"
            aria-activedescendant={!showSearch ? activeOptionId : undefined}
            tabIndex={showSearch ? -1 : 0}
            className="max-h-64 overflow-y-auto outline-none"
          >
            {visibleOptions.map((option, index) => {
              const selected = option.id === repositoryId;
              return (
                <div
                  key={option.id ?? 'all-projects'}
                  id={`${listboxId}-option-${index}`}
                  role="option"
                  aria-selected={selected}
                  onMouseEnter={() => setActiveIndex(index)}
                  onClick={() => choose(option.id)}
                  className={`flex min-h-7 cursor-pointer items-center justify-between gap-3 rounded-sm px-2.5 py-1 type-caption text-foreground ${
                    index === activeIndex ? 'bg-muted' : 'interactive-surface'
                  }`}
                >
                  <span className="flex min-w-0 items-baseline gap-2">
                    <span className="shrink-0 truncate font-medium">{option.name}</span>
                    {option.detail && (
                      <span className="min-w-0 truncate type-hint normal-case tracking-normal text-muted-foreground">
                        {option.detail}
                      </span>
                    )}
                  </span>
                  {selected && <Icon icon={CheckGlyph} size="xsm" color="inherit" />}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
