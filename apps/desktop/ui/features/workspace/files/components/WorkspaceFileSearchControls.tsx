import type { JSX, RefObject } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';

import { ChevronDownGlyph, ChevronRightGlyph } from '../../../../components/icons/index.js';
import { relativePath } from '../model/file-search.js';

export interface WorkspaceFileSearchControlsProps {
  rootPath: string | null;
  query: string;
  searchScopePath: string | null;
  matchCase: boolean;
  wholeWord: boolean;
  useRegex: boolean;
  showFilters: boolean;
  replaceOpen: boolean;
  replaceQuery: string;
  includeGlobs: string;
  excludeGlobs: string;
  searchInputRef: RefObject<HTMLInputElement | null>;
  onQueryChange: (value: string) => void;
  onToggleMatchCase: () => void;
  onToggleWholeWord: () => void;
  onToggleUseRegex: () => void;
  onToggleShowFilters: () => void;
  onClearSearchScope: () => void;
  onToggleReplaceOpen: () => void;
  onReplaceQueryChange: (value: string) => void;
  onIncludeGlobsChange: (value: string) => void;
  onExcludeGlobsChange: (value: string) => void;
}

/** Presents controlled file-name search filters without owning query state. */
export function WorkspaceFileSearchControls({
  rootPath,
  query,
  searchScopePath,
  matchCase,
  wholeWord,
  useRegex,
  showFilters,
  replaceOpen,
  replaceQuery,
  includeGlobs,
  excludeGlobs,
  searchInputRef,
  onQueryChange,
  onToggleMatchCase,
  onToggleWholeWord,
  onToggleUseRegex,
  onToggleShowFilters,
  onClearSearchScope,
  onToggleReplaceOpen,
  onReplaceQueryChange,
  onIncludeGlobsChange,
  onExcludeGlobsChange,
}: WorkspaceFileSearchControlsProps): JSX.Element {
  return (
    <div className="grid shrink-0 grid-cols-[12px_minmax(0,1fr)] gap-x-0.5 gap-y-0.5 px-2 pb-1 pt-1">
      <Tooltip content={replaceOpen ? 'Collapse replace' : 'Expand replace'} hasHoverIndication={false}>
        <button
          type="button"
          aria-label={replaceOpen ? 'Collapse replace' : 'Expand replace'}
          aria-expanded={replaceOpen}
          onClick={onToggleReplaceOpen}
          className="flex h-8 w-3 items-center justify-center text-muted-foreground opacity-75 transition-[color,opacity] duration-(--duration-fast) interactive-surface hover:text-foreground hover:opacity-100"
        >
          <Icon icon={replaceOpen ? ChevronDownGlyph : ChevronRightGlyph} size="xsm" color="inherit" />
        </button>
      </Tooltip>
      <div className="flex h-8 min-w-0 items-center gap-1 rounded-sm border border-border bg-background px-2 focus-within:border-border-strong">
        <input
          ref={searchInputRef}
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          placeholder={searchScopePath && rootPath ? `Search in ${relativePath(rootPath, searchScopePath)}` : 'Search'}
          aria-label="Search files"
          className="min-w-0 flex-1 bg-transparent text-[12.5px] text-foreground outline-none placeholder:text-muted-foreground"
        />
        <SearchToggle label="Aa" title="Match case" active={matchCase} onClick={onToggleMatchCase} />
        <SearchToggle label="ab" title="Match whole word" active={wholeWord} onClick={onToggleWholeWord} underline />
        <SearchToggle label=".*" title="Use regular expression" active={useRegex} onClick={onToggleUseRegex} />
        <Tooltip content="Toggle search details" hasHoverIndication={false}>
          <button
            type="button"
            aria-label="Toggle search details"
            aria-expanded={showFilters}
            onClick={onToggleShowFilters}
            className="flex h-4 min-w-[18px] items-center justify-center px-0.5 text-[12px] leading-none text-muted-foreground transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground"
          >
            <span className="-translate-y-[3px] leading-none">...</span>
          </button>
        </Tooltip>
      </div>
      {searchScopePath && rootPath && (
        <div className="col-start-2 flex items-center gap-2 px-1 pb-0.5 text-[11px] text-muted-foreground">
          <span className="min-w-0 flex-1 truncate">In {relativePath(rootPath, searchScopePath)}</span>
          <button
            type="button"
            onClick={onClearSearchScope}
            className="shrink-0 rounded-sm px-1 text-foreground transition-colors duration-(--duration-fast) interactive-surface"
          >
            Clear
          </button>
        </div>
      )}
      {replaceOpen && (
        <>
          <span aria-hidden="true" />
          <div className="flex h-8 min-w-0 items-center gap-1 rounded-sm border border-border bg-background px-2 focus-within:border-border-strong">
            <input
              value={replaceQuery}
              onChange={(event) => onReplaceQueryChange(event.target.value)}
              placeholder="Replace"
              aria-label="Replace files"
              className="min-w-0 flex-1 bg-transparent text-[12.5px] text-foreground outline-none placeholder:text-muted-foreground"
            />
            <span className="shrink-0 text-[12px] text-muted-foreground">AB</span>
          </div>
        </>
      )}
      {showFilters && (
        <div className="col-start-2 flex flex-col gap-1.5 pt-0.5">
          <SearchFilter label="files to include" placeholder="e.g. *.ts, src/**" value={includeGlobs} onChange={onIncludeGlobsChange} />
          <SearchFilter label="files to exclude" placeholder="e.g. *.test.ts, dist/**" value={excludeGlobs} onChange={onExcludeGlobsChange} />
        </div>
      )}
    </div>
  );
}

function SearchToggle({
  label,
  title,
  active,
  underline,
  onClick,
}: {
  label: string;
  title: string;
  active: boolean;
  underline?: boolean;
  onClick: () => void;
}): JSX.Element {
  return (
    <Tooltip content={title} hasHoverIndication={false}>
      <button
        type="button"
        aria-label={title}
        aria-pressed={active}
        onClick={onClick}
        className={
          'flex h-5 min-w-[22px] items-center justify-center rounded px-1 text-[11px] leading-none transition-colors duration-(--duration-fast) ' +
          (active ? 'bg-act/25 text-foreground' : 'text-muted-foreground interactive-surface hover:text-foreground') +
          (underline ? ' [text-decoration:underline]' : '')
        }
      >
        {label}
      </button>
    </Tooltip>
  );
}

function SearchFilter({
  label,
  placeholder,
  value,
  onChange,
}: {
  label: string;
  placeholder: string;
  value: string;
  onChange: (value: string) => void;
}): JSX.Element {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-[11px] text-muted-foreground">{label}</span>
      <input
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        className="rounded-sm border border-border bg-background px-2 py-1 text-[12.5px] text-foreground outline-none placeholder:text-muted-foreground focus:border-border-strong"
      />
    </label>
  );
}
