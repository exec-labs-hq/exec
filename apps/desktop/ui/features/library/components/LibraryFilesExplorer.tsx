import type { UIEvent } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { EmptyStateCard } from '../../../components/EmptyStateCard.js';
import { SemanticToken } from '../../../components/SemanticToken.js';
import {
  ChevronDownGlyph, ChevronRightGlyph, CodeGlyph, DocumentGlyph, FolderGlyph, OpenRefGlyph,
} from '../../../components/icons/index.js';
import { SettingsButton, SettingsError } from '../../settings/public.js';
import { MarkdownPreview } from '../../workspace/public.js';
import {
  isExecFile, isImportantFile, isMarkdownFile, normalizeLibraryPath, type LibraryProjectGroup,
} from '../model/filter-items.js';
import { resolveLibraryStateTokenTone, type LibraryItem, type LibraryLocation } from '../model/types.js';
import { LIBRARY_FILE_TREE_BATCH, useLibraryFilePreview } from '../runtime/useLibraryFilePreview.js';
import { LibraryDocumentBodySkeleton, LibraryFileTreeSkeletonRows } from './LibrarySkeletons.js';

function buildCategories(items: readonly LibraryItem[]) {
  const important = items.filter(isImportantFile);
  const exec = items.filter(item => !isImportantFile(item) && isExecFile(item));
  const docs = items.filter(item => !isImportantFile(item) && !isExecFile(item));
  return [
    { id: 'important' as const, label: 'Important files', items: important },
    { id: 'docs' as const, label: 'Documentation', items: docs },
    { id: 'exec' as const, label: '.exec', items: exec },
  ].filter(bucket => bucket.items.length > 0);
}

export function LibraryFilesExplorer({
  groups,
  locationByKey,
  scopeKey,
  openingId,
  onOpenInWorkspace,
  onOpenBrowserUrl,
  onOpenLink,
}: {
  groups: readonly LibraryProjectGroup[];
  locationByKey: ReadonlyMap<string, LibraryLocation>;
  scopeKey: string;
  openingId: string | null;
  onOpenInWorkspace: (item: LibraryItem) => void;
  onOpenBrowserUrl?: (item: LibraryItem, location: LibraryLocation, url: string) => void;
  onOpenLink?: (href: string) => void;
}): React.JSX.Element {
  const preview = useLibraryFilePreview(groups, locationByKey, scopeKey);
  const { allFiles, selectedItem, visibleLimit } = preview;
  const selectedLocation = selectedItem ? locationByKey.get(selectedItem.locationKey) : undefined;

  if (allFiles.length === 0) {
    return (
      <EmptyStateCard
        variant="hero"
        icon={DocumentGlyph}
        title="No project files found"
        description="Markdown documentation, .exec files, and important project files appear here."
        className="min-h-[340px] w-full flex-1"
      />
    );
  }

  const toggleSet = (setter: React.Dispatch<React.SetStateAction<ReadonlySet<string>>>, key: string) =>
    setter(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const handleTreeScroll = (event: UIEvent<HTMLDivElement>) => {
    if (visibleLimit >= allFiles.length) return;
    const el = event.currentTarget;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 240) {
      preview.setVisibleLimit(cur => Math.min(allFiles.length, cur + LIBRARY_FILE_TREE_BATCH));
    }
  };

  let remainingBudget = visibleLimit;

  return (
    <div className="flex h-full min-h-0 flex-1 overflow-hidden rounded-card border border-border bg-card/60 shadow-inset-hairline">
      <aside aria-label="Project files tree" className="flex h-full min-h-0 w-64 shrink-0 flex-col border-r border-border bg-background/30">
        <div ref={preview.treeScrollRef} onScroll={handleTreeScroll} className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-2">
          {groups.map(group => {
            const pCollapsed = preview.collapsedProjects.has(group.repositoryId);
            return (
              <div key={group.repositoryId} className="mb-1.5 last:mb-0">
                <button
                  type="button"
                  aria-expanded={!pCollapsed}
                  onClick={() => toggleSet(preview.setCollapsedProjects, group.repositoryId)}
                  className="flex w-full items-center justify-between gap-2 rounded-sm px-2 py-1.5 text-left type-caption font-semibold text-foreground outline-none transition-colors duration-(--duration-fast) interactive-surface focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    <Icon icon={pCollapsed ? ChevronRightGlyph : ChevronDownGlyph} size="xsm" color="secondary" />
                    <Icon icon={FolderGlyph} size="xsm" color="inherit" />
                    <span className="truncate">{group.repositoryName}</span>
                  </span>
                  <span className="shrink-0 tabular-nums type-hint normal-case tracking-normal text-muted-foreground">{group.items.length}</span>
                </button>
                {!pCollapsed && (
                  <div className="mt-0.5 space-y-1 pl-3">
                    {buildCategories(group.items).map(cat => {
                      const cKey = `${group.repositoryId}:${cat.id}`;
                      const cCollapsed = preview.collapsedCategories.has(cKey);
                      const sliceCount = cCollapsed ? 0 : Math.max(0, Math.min(cat.items.length, remainingBudget));
                      remainingBudget -= sliceCount;
                      return (
                        <div key={cKey}>
                          <button
                            type="button"
                            aria-expanded={!cCollapsed}
                            onClick={() => toggleSet(preview.setCollapsedCategories, cKey)}
                            className="flex w-full items-center justify-between gap-2 rounded-sm px-2 py-1 text-left type-hint normal-case tracking-normal text-muted-foreground outline-none transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                          >
                            <span className="flex min-w-0 items-center gap-1.5">
                              <Icon icon={cCollapsed ? ChevronRightGlyph : ChevronDownGlyph} size="xsm" color="inherit" />
                              <span className="truncate font-medium">{cat.label}</span>
                            </span>
                            <span className="shrink-0 tabular-nums">{cat.items.length}</span>
                          </button>
                          {!cCollapsed && (
                            <div className="mt-0.5 space-y-0.5 pl-3">
                              {cat.items.slice(0, sliceCount).map(file => {
                                const active = selectedItem?.id === file.id;
                                return (
                                  <button
                                    key={file.id}
                                    type="button"
                                    aria-label={`Preview file: ${file.title}`}
                                    aria-current={active ? 'true' : undefined}
                                    onClick={() => preview.setSelectedId(file.id)}
                                    className={`flex w-full items-center justify-between gap-2 rounded-sm px-2 py-1.5 text-left type-caption outline-none transition-colors duration-(--duration-fast) focus-visible:ring-2 focus-visible:ring-ring ${
                                      active ? 'bg-muted font-medium text-foreground' : 'text-muted-foreground interactive-surface hover:text-foreground'
                                    }`}
                                  >
                                    <span className="flex min-w-0 items-center gap-2">
                                      <Icon icon={isMarkdownFile(file) ? DocumentGlyph : CodeGlyph} size="xsm" color="inherit" />
                                      <span className="truncate">{file.title}</span>
                                    </span>
                                    {file.state === 'draft' && <span className="size-1.5 shrink-0 rounded-full bg-warning" />}
                                  </button>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
          {visibleLimit < allFiles.length && <LibraryFileTreeSkeletonRows count={4} />}
        </div>
      </aside>

      <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
        {selectedItem && (
          <>
            <header className="flex shrink-0 items-center justify-between gap-3 border-b border-border bg-card/80 px-5 py-3">
              <div className="min-w-0 flex-1">
                <span className="block truncate type-caption font-semibold text-foreground">{selectedItem.title}</span>
                <p className="mt-0.5 truncate type-hint normal-case tracking-normal text-muted-foreground">{normalizeLibraryPath(selectedItem.relativePath) || 'Unsaved markdown draft'}</p>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                {selectedLocation && (
                  <span className="hidden sm:inline-flex">
                    <SemanticToken tone="neutral" icon={<Icon icon={FolderGlyph} size="xsm" color="inherit" />} label={selectedLocation.repositoryName} />
                  </span>
                )}
                <SemanticToken tone={resolveLibraryStateTokenTone(selectedItem.state)} label={selectedItem.state === 'draft' ? 'Draft' : 'Saved'} />
                <SettingsButton label="Open in Workspace" busyLabel="Opening..." busy={openingId === selectedItem.id} ariaLabel={`Open file: ${selectedItem.title}`} icon={OpenRefGlyph} onClick={() => onOpenInWorkspace(selectedItem)} />
              </div>
            </header>
            <div ref={preview.previewScrollRef} aria-label="Document preview" className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-6">
              {preview.loadingPreview ? (
                <LibraryDocumentBodySkeleton />
              ) : preview.previewError ? (
                <>
                  <SettingsError message={preview.previewError} action={{ label: 'Try again', onClick: preview.retry }} />
                  <p className="type-caption text-muted-foreground">Preview unavailable.</p>
                </>
              ) : isMarkdownFile(selectedItem) ? (
                <MarkdownPreview
                  content={preview.previewText || `*${selectedItem.title}*`}
                  onOpenLink={href => {
                    if (selectedItem && selectedLocation && onOpenBrowserUrl) {
                      onOpenBrowserUrl(selectedItem, selectedLocation, href);
                    } else if (onOpenLink) {
                      onOpenLink(href);
                    }
                  }}
                />
              ) : (
                <pre className="overflow-x-auto rounded-sm border border-border bg-background/60 p-4 type-mono text-foreground">
                  {preview.previewText || `// ${normalizeLibraryPath(selectedItem.relativePath) || selectedItem.title}`}
                </pre>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
