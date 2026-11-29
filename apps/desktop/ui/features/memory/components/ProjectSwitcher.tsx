import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { ErrorNotice } from '../../../components/ErrorNotice.js';
import { CheckGlyph, ChevronDownGlyph, FolderGlyph } from '../../../components/icons/index.js';
import { extractHostIdFromId, isRemoteHostId } from '../../../entities/ssh-host/public.js';
import { HostStatusBadge } from '../../hosts/public.js';
import { projectDisplayPath, projectLabels, projectLabelText } from '../model/project-labels.js';
import type { ProjectSummary } from '../model/types.js';

export interface ProjectSwitcherProps {
  projects: readonly ProjectSummary[];
  projectId: string | null;
  activeProjectId?: string | null;
  activeProjectName?: string | null;
  allowAll?: boolean;
  disabled?: boolean;
  error?: string | null;
  onRetry?: () => void;
  onChange: (projectId: string | null) => void;
}

interface ProjectOption {
  value: string | null;
  label: string;
  detail: string | null;
}

function matchesSearch(option: ProjectOption, query: string): boolean {
  const cleanValue = option.value ? (projectDisplayPath(option.value) ?? '') : '';
  const haystack = [option.label, option.detail ?? '', cleanValue].join(' ').toLocaleLowerCase();
  return haystack.includes(query);
}

export function ProjectSwitcher({
  projects,
  projectId,
  activeProjectId,
  activeProjectName,
  allowAll = true,
  disabled = false,
  error,
  onRetry,
  onChange,
}: ProjectSwitcherProps): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const listboxRef = useRef<HTMLDivElement>(null);
  const typeaheadRef = useRef({ value: '', at: 0 });
  const listboxId = useId();
  const selectedValue = projectId;
  const selectedIsKnown = projectId === null || projects.some((project) => project.project_id === projectId);
  const fallbackName = projectId === activeProjectId
    ? activeProjectName?.trim() || 'Current project'
    : 'Selected project';
  const allOption: ProjectOption = { value: null, label: 'All projects', detail: null };
  const labels = projectLabels(projects);
  const options: ProjectOption[] = [
    ...(allowAll ? [allOption] : []),
    ...(!selectedIsKnown && projectId !== null ? [{ value: projectId, label: fallbackName, detail: null }] : []),
    ...projects.map((project) => ({ value: project.project_id, ...labels.get(project.project_id)! })),
  ];
  const showSearch = projects.length > 7;
  const searchQuery = search.trim().toLocaleLowerCase();
  const visibleOptions = searchQuery
    ? options.filter((option) => option.value === null || matchesSearch(option, searchQuery))
    : options;
  const selectedOption = options.find((option) => option.value === selectedValue);
  const selectedLabel = selectedOption?.label ?? (allowAll ? 'All projects' : 'Choose a project');
  const selectedText = selectedOption ? projectLabelText(selectedOption) : selectedLabel;
  const selectedHostId = extractHostIdFromId(selectedValue);
  useEffect(() => {
    if (!open) return;
    (showSearch ? searchRef.current : listboxRef.current)?.focus();
    const closeOnOutside = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', closeOnOutside);
    return () => document.removeEventListener('pointerdown', closeOnOutside);
  }, [open, showSearch]);

  const close = (restoreFocus: boolean) => {
    setOpen(false);
    setSearch('');
    if (restoreFocus) triggerRef.current?.focus();
  };
  const choose = (value: string | null) => {
    onChange(value);
    close(true);
  };
  const openMenu = () => {
    setSearch('');
    setActiveIndex(Math.max(0, options.findIndex((option) => option.value === selectedValue)));
    setOpen(true);
  };
  const onMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const activeOption = visibleOptions[activeIndex];
    if (event.key === 'Escape') {
      event.preventDefault();
      close(true);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (visibleOptions.length === 0) return;
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setActiveIndex((index) => (index + step + visibleOptions.length) % visibleOptions.length);
    } else if (event.key === 'Enter' && activeOption) {
      event.preventDefault();
      choose(activeOption.value);
    } else if (event.key.length === 1 && event.target !== searchRef.current && !event.ctrlKey && !event.metaKey && !event.altKey) {
      const now = Date.now();
      const prior = typeaheadRef.current;
      const query = (now - prior.at < 500 ? prior.value : '') + event.key.toLocaleLowerCase();
      typeaheadRef.current = { value: query, at: now };
      const match = visibleOptions.findIndex((option) => option.label.toLocaleLowerCase().startsWith(query));
      if (match >= 0) setActiveIndex(match);
    }
  };

  return (
    <div ref={rootRef} className="relative inline-flex min-w-0 items-center gap-2">
      <button
        ref={triggerRef}
        type="button"
        aria-label={`Memory project: ${selectedText}`}
        title={selectedText}
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => open ? close(false) : openMenu()}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            openMenu();
          }
        }}
        className="flex h-7 shrink-0 min-w-0 max-w-56 items-center gap-1.5 rounded-sm border border-border bg-card px-2.5 type-button text-foreground outline-none transition-colors duration-(--duration-fast) interactive-surface hover:border-border-strong focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60"
      >
        <Icon icon={FolderGlyph} size="xsm" color="inherit" />
        <span className="max-w-36 truncate sm:max-w-48">{selectedLabel}</span>
        {selectedOption?.detail && <span className="max-w-28 truncate font-normal text-muted-foreground">{selectedOption.detail}</span>}
        {isRemoteHostId(selectedHostId) && <HostStatusBadge hostId={selectedHostId} />}
        <Icon icon={ChevronDownGlyph} size="xsm" color="secondary" />
      </button>
      {error && <ErrorNotice title="Projects unavailable" />}
      {open && (
        <div onKeyDown={onMenuKeyDown} className="absolute left-0 top-full z-40 mt-1 w-72 max-w-[calc(100vw-2rem)] rounded-card border border-border-strong bg-card p-1.5 shadow-floating">
          {showSearch && (
            <input
              ref={searchRef}
              type="search"
              aria-label="Search projects"
              aria-controls={listboxId}
              aria-activedescendant={`${listboxId}-option-${activeIndex}`}
              value={search}
              onChange={(event) => {
                const next = event.target.value;
                setSearch(next);
                const nextQuery = next.trim().toLocaleLowerCase();
                setActiveIndex(allowAll && options.slice(1).some((option) => matchesSearch(option, nextQuery)) ? 1 : 0);
              }}
              placeholder="Search projects"
              className="mb-1 h-8 w-full rounded-sm border border-border bg-background px-2 type-caption text-foreground outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
            />
          )}
          <div
            ref={listboxRef}
            id={listboxId}
            role="listbox"
            aria-label="Memory projects"
            aria-activedescendant={`${listboxId}-option-${activeIndex}`}
            tabIndex={showSearch ? -1 : 0}
            className="max-h-64 overflow-y-auto outline-none"
          >
            {visibleOptions.map((option, index) => {
              const optionHostId = extractHostIdFromId(option.value);
              return (
                <div
                  key={option.value === null ? 'all-projects' : `project:${option.value}`}
                  id={`${listboxId}-option-${index}`}
                  role="option"
                  aria-selected={option.value === selectedValue}
                  onMouseEnter={() => setActiveIndex(index)}
                  onClick={() => choose(option.value)}
                  title={option.value ? (projectDisplayPath(option.value) ?? undefined) : undefined}
                  className={`flex min-h-7 cursor-pointer items-center justify-between gap-3 rounded-sm px-2 py-1 type-caption text-foreground ${index === activeIndex ? 'bg-muted' : 'interactive-surface'}`}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="shrink-0 truncate">{option.label}</span>
                    {option.detail && <span className="min-w-0 truncate type-hint normal-case tracking-normal text-muted-foreground">{option.detail}</span>}
                    {isRemoteHostId(optionHostId) && <HostStatusBadge hostId={optionHostId} />}
                  </span>
                  {option.value === selectedValue && <Icon icon={CheckGlyph} size="xsm" color="inherit" />}
                </div>
              );
            })}
            {visibleOptions.length === 1 && search.trim() && <p className="px-2 py-1.5 type-caption text-muted-foreground">No matching projects</p>}
          </div>
          {error && (
            <div className="mt-1 flex items-center justify-between gap-2 border-t border-border px-2 pt-2">
              <span className="type-caption text-muted-foreground">Projects unavailable</span>
              {onRetry && <button type="button" onClick={onRetry} className="rounded-sm px-2 py-1 type-caption font-medium text-primary interactive-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">Try again</button>}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
