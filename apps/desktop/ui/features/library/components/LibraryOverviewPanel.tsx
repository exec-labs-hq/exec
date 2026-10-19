import { useMemo, useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import {
  SemanticToken,
  type SemanticTokenTone,
} from '../../../components/SemanticToken.js';
import {
  ArtifactsGlyph,
  BrainstormModeGlyph,
  CanvasGlyph,
  ChevronRightGlyph,
  DocumentGlyph,
  FolderGlyph,
} from '../../../components/icons/index.js';
import { SettingsEmpty, SettingsGroup } from '../../settings/public.js';
import type { LibraryOverviewStats, LibraryProjectGroup } from '../model/filter-items.js';
import type { LibraryItem, LibraryLocation } from '../model/types.js';
import { formatLibraryTime, LibraryItemRow } from './LibraryItemRow.js';

const INITIAL_VISIBLE_PROJECTS = 4;

function buildStatCards(stats: LibraryOverviewStats): ReadonlyArray<{
  label: string;
  value: number;
  icon: typeof FolderGlyph;
  tokens: ReadonlyArray<{ label: string; tone: SemanticTokenTone }>;
}> {
  const savedGenerations = Math.max(0, stats.generationCount - stats.draftGenerationCount);
  const savedArtifacts = Math.max(0, stats.artifactCount - stats.draftArtifactCount);
  const savedCanvases = Math.max(0, stats.canvasCount - stats.draftCanvasCount);
  const otherFiles = Math.max(0, stats.fileCount - stats.markdownCount);
  return [
    {
      label: 'Projects',
      value: stats.projectCount,
      icon: FolderGlyph,
      tokens: [{ label: `${stats.worktreeCount} ${stats.worktreeCount === 1 ? 'worktree' : 'worktrees'}`, tone: 'neutral' }],
    },
    {
      label: 'Files',
      value: stats.fileCount,
      icon: DocumentGlyph,
      tokens: [
        { label: `${stats.markdownCount} markdown`, tone: 'neutral' },
        ...(otherFiles > 0 ? [{ label: `${otherFiles} config`, tone: 'neutral' as const }] : []),
      ],
    },
    {
      label: 'Generations',
      value: stats.generationCount,
      icon: BrainstormModeGlyph,
      tokens: [
        { label: `${savedGenerations} saved`, tone: 'neutral' },
        ...(stats.draftGenerationCount > 0 ? [{ label: `${stats.draftGenerationCount} draft`, tone: 'warning' as const }] : []),
      ],
    },
    {
      label: 'Artifacts',
      value: stats.artifactCount,
      icon: ArtifactsGlyph,
      tokens: [
        { label: `${savedArtifacts} saved`, tone: 'neutral' },
        ...(stats.draftArtifactCount > 0 ? [{ label: `${stats.draftArtifactCount} draft`, tone: 'warning' as const }] : []),
      ],
    },
    {
      label: 'Canvases',
      value: stats.canvasCount,
      icon: CanvasGlyph,
      tokens: [
        { label: `${savedCanvases} saved`, tone: 'neutral' },
        ...(stats.draftCanvasCount > 0 ? [{ label: `${stats.draftCanvasCount} draft`, tone: 'warning' as const }] : []),
      ],
    },
  ];
}

export function LibraryOverviewPanel({
  stats,
  projects,
  recentItems,
  locationByKey,
  openingId,
  onSelectProject,
  onOpenItem,
}: {
  stats: LibraryOverviewStats;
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
  const statCards = buildStatCards(stats);

  return (
    <div className="flex flex-col gap-6 [&>section]:mt-0">
      <div className="grid grid-cols-2 gap-3.5 sm:grid-cols-3 lg:grid-cols-5">
        {statCards.map(card => (
          <div key={card.label} className="flex min-h-[112px] flex-col justify-between gap-3 rounded-card border border-border bg-card/60 p-4 shadow-inset-hairline">
            <div className="flex items-center justify-between gap-2 text-muted-foreground">
              <span className="type-hint normal-case tracking-normal">{card.label}</span>
              <Icon icon={card.icon} size="xsm" color="inherit" />
            </div>
            <p className="text-2xl font-semibold tracking-tight tabular-nums text-foreground">{card.value}</p>
            <div className="flex flex-wrap items-center gap-1.5">
              {card.tokens.map(token => (
                <SemanticToken key={token.label} tone={token.tone} label={token.label} />
              ))}
            </div>
          </div>
        ))}
      </div>

      {sortedProjects.length > 0 && (
        <section className="flex flex-col gap-2.5">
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
              <span className="type-hint normal-case tracking-normal text-muted-foreground">{sortedProjects.length}</span>
            )}
          </div>
          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
            {visibleProjects.map(project => {
              const updated = formatLibraryTime(project.updatedAt);
              return (
                <button
                  key={project.repositoryId}
                  type="button"
                  aria-label={`Browse project: ${project.repositoryName}`}
                  onClick={() => onSelectProject(project.repositoryId)}
                  className="group flex min-h-[108px] flex-col justify-between gap-3.5 rounded-card border border-border bg-card/60 p-4 text-left shadow-inset-hairline outline-none transition-colors duration-(--duration-fast) interactive-surface hover:border-border-strong focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <span className="flex w-full items-center justify-between gap-3">
                    <span className="flex min-w-0 flex-1 items-center gap-3">
                      <span className="flex size-9 shrink-0 items-center justify-center rounded-sm border border-border/60 bg-muted/60 text-muted-foreground transition-colors duration-(--duration-fast) group-hover:text-foreground">
                        <Icon icon={FolderGlyph} size="sm" color="inherit" />
                      </span>
                      <span className="min-w-0 flex-1 truncate type-caption font-semibold text-foreground">{project.repositoryName}</span>
                    </span>
                    <span className="flex shrink-0 items-center gap-1.5 text-muted-foreground">
                      {updated && <span className="type-hint normal-case tracking-normal tabular-nums text-muted-foreground">{updated}</span>}
                      <span className="flex size-5 items-center justify-center text-muted-foreground/60 transition-transform duration-(--duration-fast) group-hover:translate-x-0.5 group-hover:text-foreground">
                        <Icon icon={ChevronRightGlyph} size="xsm" color="inherit" />
                      </span>
                    </span>
                  </span>
                  <span className="flex flex-wrap items-center gap-2">
                    <SemanticToken tone="neutral" icon={<Icon icon={DocumentGlyph} size="xsm" color="inherit" />} label={`${project.fileCount} ${project.fileCount === 1 ? 'file' : 'files'}`} />
                    <SemanticToken tone="neutral" icon={<Icon icon={BrainstormModeGlyph} size="xsm" color="inherit" />} label={`${project.generationCount} ${project.generationCount === 1 ? 'generation' : 'generations'}`} />
                    <SemanticToken tone="neutral" icon={<Icon icon={ArtifactsGlyph} size="xsm" color="inherit" />} label={`${project.artifactCount} ${project.artifactCount === 1 ? 'artifact' : 'artifacts'}`} />
                    <SemanticToken tone="neutral" icon={<Icon icon={CanvasGlyph} size="xsm" color="inherit" />} label={`${project.canvasCount} ${project.canvasCount === 1 ? 'canvas' : 'canvases'}`} />
                  </span>
                </button>
              );
            })}
          </div>
        </section>
      )}

      <SettingsGroup title="Recently updated" note={String(recentItems.length)}>
        {recentItems.length > 0 ? (
          recentItems.map(item => (
            <LibraryItemRow
              key={item.id}
              item={item}
              contextLabel={locationByKey.get(item.locationKey)?.repositoryName}
              opening={openingId === item.id}
              onOpen={() => onOpenItem(item)}
            />
          ))
        ) : (
          <SettingsEmpty title="No items in your Library yet" description="Files, generations, artifacts, and canvases appear here as you work." />
        )}
      </SettingsGroup>
    </div>
  );
}
