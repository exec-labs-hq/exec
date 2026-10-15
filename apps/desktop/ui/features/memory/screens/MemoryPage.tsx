import { useCallback, useState } from 'react';
import type { MemoryTab } from '../model/routes.js';
import {
  memoryRouteForDetail,
  memoryRouteForTab,
  parseMemorySubRoute,
} from '../model/routes.js';
import { MemoryHeader } from '../components/MemoryHeader.js';
import { MemoryTabBar } from '../components/MemoryTabBar.js';
import { ProjectSwitcher } from '../components/ProjectSwitcher.js';
import { useCandidateReview } from '../runtime/useCandidateReview.js';
import { useMemoryProject } from '../runtime/useMemoryProject.js';
import { useProcessing } from '../runtime/useProcessing.js';
import { useSources } from '../runtime/useSources.js';
import { CandidateDetailScreen } from './CandidateDetailScreen.js';
import { MemoryDetailScreen } from './MemoryDetailScreen.js';
import { MemorySearchScreen } from './MemorySearchScreen.js';
import { ReviewQueueScreen } from './ReviewQueueScreen.js';
import { SourceDetailScreen } from './SourceDetailScreen.js';
import { SourcesScreen } from './SourcesScreen.js';
import { TrajectoryDetailScreen } from './TrajectoryDetailScreen.js';
import { TrajectoryListScreen } from './TrajectoryListScreen.js';

import { projectDisplayText } from '../model/project-labels.js';
export interface MemoryPageProps {
  route: string;
  userId?: string | null;
  userImageUrl?: string | null;
  activeProjectId?: string | null;
  activeProjectName?: string | null;
  onNavigate: (route: string) => void;
}

export function MemoryPage({
  route,
  userId,
  userImageUrl,
  activeProjectId,
  activeProjectName,
  onNavigate,
}: MemoryPageProps): React.JSX.Element {
  const parsed = parseMemorySubRoute(route);
  const activeTab: MemoryTab = parsed.tab;
  const [showFirstRunNotice, setShowFirstRunNotice] = useState(Boolean(parsed.isFirstRun));
  const project = useMemoryProject({ activeProjectId, userId });
  const selectedProject = project.projects.find((item) => item.project_id === project.projectId);
  const selectedProjectName = projectDisplayText(project.projects, selectedProject?.project_id)
    ?? (project.projectId && project.projectId === activeProjectId ? activeProjectName : null);
  const detailProjectName = parsed.memoryProjectId
    ? projectDisplayText(project.projects, parsed.memoryProjectId)
    : selectedProjectName;
  const isDrillDown =
    Boolean(parsed.memoryId) ||
    Boolean(parsed.candidateId) ||
    Boolean(parsed.trajectoryId) ||
    Boolean(parsed.sourceId) ||
    parsed.tab === 'sources';
  const isProcessingOpen = parsed.tab === 'review' && parsed.reviewView === 'processing';

  const processing = useProcessing({
    projectId: project.projectId,
    enabled: !isDrillDown && (activeTab === 'review' || activeTab === 'trajectories'),
    isOpen: isProcessingOpen,
  });
  const {
    candidates,
    pendingCount,
    loading: reviewLoading,
    loadingMore: reviewLoadingMore,
    hasMore: reviewHasMore,
    error: reviewError,
    refresh: refreshReview,
    loadMore: loadMoreReview,
    approve,
    dismiss,
  } = useCandidateReview({ projectId: project.projectId });
  const {
    sources,
    toggleSource,
    setContentLevel,
    purgeSource,
    setupMcp,
    syncSource,
  } = useSources();

  const handleTabChange = useCallback(
    (tab: MemoryTab) => {
      onNavigate(memoryRouteForTab(tab));
    },
    [onNavigate],
  );

  const activeSource = parsed.sourceId
    ? sources.find((s) => s.id === parsed.sourceId)
    : null;
  const projectSelector = (
    <ProjectSwitcher
      projects={project.projects}
      projectId={project.projectId}
      activeProjectId={activeProjectId}
      activeProjectName={activeProjectName}
      disabled={project.loading}
      error={project.error}
      onRetry={() => void project.refresh()}
      onChange={project.selectProject}
    />
  );

  return (
    <div className="h-full overflow-y-auto bg-background">
      <main className="mx-auto flex min-h-full w-full max-w-[880px] flex-col px-4 pb-16 pt-10 sm:px-6 md:px-8">
        {!isDrillDown && (
          <div className="mb-6 flex flex-col gap-4">
            <MemoryHeader
              onOpenSources={() => onNavigate('memory:sources')}
            />

            {showFirstRunNotice && (
              <div className="flex items-center justify-between gap-3 rounded-sm border border-primary/20 bg-primary/5 px-4 py-3 shadow-panel backdrop-blur-sm">
                <span className="text-xs text-foreground/80">
                  Syncing coding-agent history on this Mac. Hidden reasoning is not stored.
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => onNavigate('memory:sources')}
                    className="text-xs font-medium text-primary interactive-surface hover:underline"
                  >
                    View sources
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowFirstRunNotice(false)}
                    className="text-xs text-muted-foreground interactive-surface hover:text-foreground p-1"
                    aria-label="Dismiss notice"
                  >
                    ✕
                  </button>
                </div>
              </div>
            )}

            <MemoryTabBar
              activeTab={activeTab}
              onTabChange={handleTabChange}
              pendingCount={pendingCount}
            />
          </div>
        )}

        {/* Content routing */}
        {parsed.memoryId ? (
          <MemoryDetailScreen
            memoryId={parsed.memoryId}
            userImageUrl={userImageUrl}
            projectId={parsed.memoryProjectId ?? project.projectId}
            projectName={detailProjectName}
            projects={project.projects}
            onBack={() => onNavigate('memory')}
            onOpenTrajectory={(tid) => onNavigate(memoryRouteForDetail('trajectory', tid))}
            onScopeChanged={(scopeId) => onNavigate(memoryRouteForDetail('memory', parsed.memoryId!, scopeId))}
          />
        ) : parsed.candidateId ? (
          <CandidateDetailScreen
            candidateId={parsed.candidateId}
            projectId={project.projectId}
            projects={project.projects}
            onBack={() => onNavigate('memory:review')}
            onApprove={approve}
            onDismiss={dismiss}
            onOpenTrajectory={(tid) => onNavigate(memoryRouteForDetail('trajectory', tid))}
          />
        ) : parsed.trajectoryId ? (
          <TrajectoryDetailScreen
            trajectoryId={parsed.trajectoryId}
            projectName={selectedProjectName}
            onBack={() => onNavigate('memory:trajectories')}
            onProcess={processing.process}
          />
        ) : parsed.sourceId && activeSource ? (
          <SourceDetailScreen
            source={activeSource}
            onBack={() => onNavigate('memory:sources')}
            onToggleEnabled={toggleSource}
            onContentLevelChange={setContentLevel}
            onSyncSource={syncSource}
            onPurgeData={purgeSource}
            onSetupMcp={setupMcp}
          />
        ) : parsed.tab === 'sources' ? (
          <SourcesScreen
            onBack={() => onNavigate('memory')}
            onOpenSource={(sid) => onNavigate(memoryRouteForDetail('source', sid))}
          />
        ) : (
          <div id="memory-tab-panel" role="tabpanel" aria-labelledby={`memory-tab-${activeTab}`} className="flex flex-1 flex-col">
            {activeTab === 'review' ? (
              <ReviewQueueScreen
                projectSelector={projectSelector}
                candidates={candidates}
                projects={project.projects}
                projectId={project.projectId}
                loading={reviewLoading}
                loadingMore={reviewLoadingMore}
                hasMore={reviewHasMore}
                error={reviewError}
                onRetry={() => void refreshReview()}
                onLoadMore={() => void loadMoreReview()}
                onOpenCandidate={(cid) => onNavigate(memoryRouteForDetail('candidate', cid))}
                onViewMemories={() => handleTabChange('memories')}
                view={parsed.reviewView ?? 'suggested'}
                processing={processing.status}
                processingLoading={processing.loading}
                processingError={processing.error}
                onRefreshProcessing={() => void processing.refresh()}
                onViewChange={(view) => onNavigate(view === 'processing' ? 'memory:review:processing' : 'memory:review')}
                onRetryProcessing={(jobId) => void processing.retry(jobId)}
                onDismissProcessing={(jobId) => void processing.dismiss(jobId)}
                onProcessProcessing={(trajectoryId) => void processing.process(trajectoryId)}
              />
            ) : activeTab === 'trajectories' ? (
              <TrajectoryListScreen
                projectSelector={projectSelector}
                activeProjectId={project.projectId}
                projects={project.projects}
                activeProjectName={selectedProjectName}
                processingItems={processing.status?.items}
                onOpenTrajectory={(tid) => onNavigate(memoryRouteForDetail('trajectory', tid))}
                onProcess={(trajectoryId) => void processing.process(trajectoryId)}
              />
            ) : (
              <MemorySearchScreen
                userImageUrl={userImageUrl}
                projectSelector={projectSelector}
                activeProjectId={project.projectId}
                projects={project.projects}
                activeProjectName={selectedProjectName}
                onSelectProject={project.selectProject}
                onMemoryCreated={() => void project.refresh()}
                onOpenMemory={(mid, projectId) => onNavigate(memoryRouteForDetail('memory', mid, projectId))}
              />
            )}
          </div>
        )}
      </main>
    </div>
  );
}
