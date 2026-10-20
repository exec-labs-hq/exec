import { useMemo, useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { EmptyStateCard } from '../../../components/EmptyStateCard.js';
import {
  ArtifactsGlyph,
  ChevronRightGlyph,
  FolderGlyph,
} from '../../../components/icons/index.js';
import { SettingsGroup } from '../../settings/public.js';
import type { LibraryOverviewStats, LibraryProjectGroup } from '../model/filter-items.js';
import type { LibraryItem, LibraryLocation } from '../model/types.js';
import { formatLibraryTime, LibraryItemRow } from './LibraryItemRow.js';

const INITIAL_VISIBLE_PROJECTS = 4;

function OverviewCountBadge({ count }: { count: number }): React.JSX.Element {
  return (
    <span className="inline-flex min-w-5 shrink-0 items-center justify-center rounded-pill bg-muted px-2 py-0.5 tabular-nums type-hint normal-case tracking-normal text-muted-foreground">
      {count}
    </span>
  );
}

function formatProjectCounts(project: LibraryProjectGroup): string {
  const parts: string[] = [];
  if (project.fileCount > 0) parts.push(`${project.fileCount} ${project.fileCount === 1 ? 'file' : 'files'}`);
  if (project.generationCount > 0) parts.push(`${project.generationCount} ${project.generationCount === 1 ? 'generation' : 'generations'}`);
  if (project.artifactCount > 0) parts.push(`${project.artifactCount} ${project.artifactCount === 1 ? 'artifact' : 'artifacts'}`);
  if (project.canvasCount > 0) parts.push(`${project.canvasCount} ${project.canvasCount === 1 ? 'canvas' : 'canvases'}`);
  return parts.length > 0 ? parts.join(' · ') : 'Empty project';
}

export function LibraryOverviewPanel({
  projects,
  recentItems,
  locationByKey,
  openingId,
  onSelectProject,
  onOpenItem,
}: {
  stats?: LibraryOverviewStats;
  projects: readonly LibraryProjectGroup[];
  recentItems: readonly LibraryItem[];
  locationByKey: ReadonlyMap<string, LibraryLocation>;
  openingId: string | null;
  onSelectProject: (repositoryId: string) => void;
  onOpenItem: (item: LibraryItem) => void;
}): React.JSX.Element {
  const [showAllProjects, setShowAllProjects] = useState(false);
  const sortedProjects = useMemo(
    () => [...projects].sort((l, r) => r.updatedAt - l.updatedAt || l.repositoryName.localeCompare(r.repositoryName)),
    [projects],
  );
  const visibleProjects = showAllProjects ? sortedProjects : sortedProjects.slice(0, INITIAL_VISIBLE_PROJECTS);
  const hiddenProjectCount = Math.max(0, sortedProjects.length - INITIAL_VISIBLE_PROJECTS);

  if (recentItems.length === 0) {
    return (
      <EmptyStateCard
        variant="hero"
        icon={ArtifactsGlyph}
        title="No items in your Library yet"
        description="Files, generations, artifacts, and canvases appear here as you work."
        className="min-h-[340px] w-full flex-1"
      />
    );
  }

  return (
    <div className="flex flex-col gap-5 [&>section]:mt-0">

      {sortedProjects.length > 0 && (
        <section className="flex flex-col gap-2">
          <div className="flex items-center justify-between gap-3 px-1">
            <h2 className="type-hint normal-case tracking-normal text-muted-foreground">Projects</h2>
            {hiddenProjectCount > 0 ? (
              <button
                type="button"
                aria-expanded={showAllProjects}
                onClick={() => setShowAllProjects(current => !current)}
                className="rounded-sm px-1.5 py-0.5 type-hint normal-case tracking-normal text-muted-foreground outline-none transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
              >
                {showAllProjects ? 'Show less' : `Show all (${sortedProjects.length})`}
              </button>
            ) : (
              <OverviewCountBadge count={sortedProjects.length} />
            )}
          </div>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
            {visibleProjects.map(project => {
              const updated = formatLibraryTime(project.updatedAt);
              const countsLabel = formatProjectCounts(project);
              return (
                <button
                  key={project.repositoryId}
                  type="button"
                  aria-label={`Browse project: ${project.repositoryName}`}
                  onClick={() => onSelectProject(project.repositoryId)}
                  className="group flex items-center justify-between gap-2.5 rounded-sm border border-border bg-card/60 px-3 py-2.5 text-left shadow-inset-hairline outline-none transition-colors duration-(--duration-fast) interactive-surface hover:border-border-strong focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <span className="flex min-w-0 flex-1 items-center gap-2.5">
                    <span className="flex size-7 shrink-0 items-center justify-center rounded-compact-control border border-border/60 bg-muted/60 text-muted-foreground transition-colors duration-(--duration-fast) group-hover:text-foreground">
                      <Icon icon={FolderGlyph} size="xsm" color="inherit" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate type-caption font-medium text-foreground">{project.repositoryName}</span>
                      <span className="block truncate type-hint normal-case tracking-normal text-muted-foreground">
                        {updated ? `${countsLabel} · ${updated}` : countsLabel}
                      </span>
                    </span>
                  </span>
                  <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground/60 transition-transform duration-(--duration-fast) group-hover:translate-x-0.5 group-hover:text-foreground">
                    <Icon icon={ChevronRightGlyph} size="xsm" color="inherit" />
                  </span>
                </button>
              );
            })}
          </div>
        </section>
      )}

      <SettingsGroup
        title="Recently updated"
        action={<OverviewCountBadge count={recentItems.length} />}
      >
        {recentItems.map(item => (
          <LibraryItemRow
            key={item.id}
            item={item}
            contextLabel={locationByKey.get(item.locationKey)?.repositoryName}
            opening={openingId === item.id}
            onOpen={() => onOpenItem(item)}
          />
        ))}
      </SettingsGroup>
    </div>
  );
}
