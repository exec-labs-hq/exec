import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const workspaceRightPanelHostSource = readFileSync(
  new URL('../ui/features/workspace/right-panel/WorkspaceRightPanelHost.tsx', import.meta.url),
  'utf8',
);
const workspaceRightPanelControllerSource = readFileSync(
  new URL('../ui/features/workspace/right-panel/useWorkspaceRightPanelController.ts', import.meta.url),
  'utf8',
);
const workspaceRightPanelChangesSource = readFileSync(
  new URL('../ui/features/workspace/right-panel/WorkspaceRightPanelChanges.tsx', import.meta.url),
  'utf8',
);
const workspaceRightPanelFilesSource = readFileSync(
  new URL('../ui/features/workspace/right-panel/WorkspaceRightPanelFiles.tsx', import.meta.url),
  'utf8',
);
const workspaceRightPanelPlansSource = readFileSync(
  new URL('../ui/features/workspace/right-panel/WorkspaceRightPanelPlans.tsx', import.meta.url),
  'utf8',
);
const workspaceRailDestinationsSource = readFileSync(
  new URL('../ui/features/workspace/rail/WorkspaceRailDestinations.tsx', import.meta.url),
  'utf8',
);
const workspaceRailShellSource = readFileSync(
  new URL('../ui/features/workspace/rail/WorkspaceRailShell.tsx', import.meta.url),
  'utf8',
);
const workspaceRailPlanBranchSource = readFileSync(
  new URL('../ui/features/workspace/rail/WorkspaceRailPlanBranch.tsx', import.meta.url),
  'utf8',
);
const workspaceRailChangesBranchSource = readFileSync(
  new URL('../ui/features/workspace/rail/WorkspaceRailChangesBranch.tsx', import.meta.url),
  'utf8',
);
const agentSessionsSource = readFileSync(
  new URL('../ui/features/workspace/right-panel/agent-sessions/AgentSessionsPane.tsx', import.meta.url),
  'utf8',
);
const agentSessionsListSource = readFileSync(
  new URL('../ui/features/workspace/right-panel/agent-sessions/AgentSessionsList.tsx', import.meta.url),
  'utf8',
);
const workspaceRightPanelSessionsSource = readFileSync(
  new URL('../ui/features/workspace/right-panel/WorkspaceRightPanelSessions.tsx', import.meta.url),
  'utf8',
);
const agentSessionRowSource = readFileSync(
  new URL('../ui/features/agent-sessions/components/AgentSessionRow.tsx', import.meta.url),
  'utf8',
);
const consoleRightPanelRegionSource = readFileSync(new URL('../ui/app/console/composition/ConsoleRightPanelRegion.tsx', import.meta.url), 'utf8');
const planPanelSource = readFileSync(
  new URL('../ui/features/goals/inspector/PlanPanel.tsx', import.meta.url),
  'utf8',
);
const reviewFindingContextSource = readFileSync(
  new URL('../ui/features/reviews/model/review-finding-context.ts', import.meta.url),
  'utf8',
);
const planInspectorRailSource = readFileSync(
  new URL('../ui/features/goals/inspector/PlanInspectorRail.tsx', import.meta.url),
  'utf8',
);
const planEditorPageSource = readFileSync(
  new URL('../ui/features/goals/editor/PlanEditorPage.tsx', import.meta.url),
  'utf8',
);
const planEditorInspectorSource = readFileSync(
  new URL('../ui/features/goals/editor/components/PlanEditorInspector.tsx', import.meta.url),
  'utf8',
);
const openWorkspaceFileSource = readFileSync(
  new URL('../ui/features/workspace/files/useOpenWorkspaceFile.ts', import.meta.url),
  'utf8',
);
const openWorkspaceDiffSource = readFileSync(
  new URL('../ui/features/workspace/diffs/useOpenWorkspaceDiff.ts', import.meta.url),
  'utf8',
);
const fileSearchSource = readFileSync(
  new URL('../ui/features/workspace/files/useWorkspaceFileSearch.ts', import.meta.url),
  'utf8',
);
const fileSearchModelSource = readFileSync(
  new URL('../ui/features/workspace/files/model/file-search.ts', import.meta.url),
  'utf8',
);
const fileTreeSource = readFileSync(
  new URL('../ui/features/workspace/files/useWorkspaceFileTree.ts', import.meta.url),
  'utf8',
);
const fileTreeModelSource = readFileSync(
  new URL('../ui/features/workspace/files/model/file-tree.ts', import.meta.url),
  'utf8',
);
const workspaceEntryActionsSource = readFileSync(
  new URL('../ui/features/workspace/files/useWorkspaceEntryActions.ts', import.meta.url),
  'utf8',
);
const workspaceEntryActionsModelSource = readFileSync(
  new URL('../ui/features/workspace/files/model/workspace-entry-actions.ts', import.meta.url),
  'utf8',
);
const workspaceFileTreePresentationSource = readFileSync(
  new URL('../ui/features/workspace/files/components/WorkspaceFileTree.tsx', import.meta.url),
  'utf8',
);
const workspaceFileSearchControlsSource = readFileSync(
  new URL('../ui/features/workspace/files/components/WorkspaceFileSearchControls.tsx', import.meta.url),
  'utf8',
);
const workspaceFileSearchResultsSource = readFileSync(
  new URL('../ui/features/workspace/files/components/WorkspaceFileSearchResults.tsx', import.meta.url),
  'utf8',
);
const workspaceGitChangesSource = readFileSync(
  new URL('../ui/features/workspace/changes/useWorkspaceGitChanges.ts', import.meta.url),
  'utf8',
);
const workspaceChangesListSource = readFileSync(
  new URL('../ui/features/workspace/changes/components/WorkspaceChangesFileList.tsx', import.meta.url),
  'utf8',
);
const workspaceChangesGroupSource = readFileSync(
  new URL('../ui/features/workspace/changes/components/WorkspaceChangesFileGroup.tsx', import.meta.url),
  'utf8',
);
const workspaceChangesModelSource = readFileSync(
  new URL('../ui/features/workspace/changes/model/visible-changes.ts', import.meta.url),
  'utf8',
);
const gitStatusRefreshSource = readFileSync(
  new URL('../ui/features/workspace/changes/model/git-status-refresh.ts', import.meta.url),
  'utf8',
);
const workspacePublicSource = readFileSync(
  new URL('../ui/features/workspace/public.ts', import.meta.url),
  'utf8',
);
const iconsSource = readFileSync(
  new URL('../ui/components/icons/catalog/workspace.ts', import.meta.url),
  'utf8',
);

test('the right panel consolidates file-name search into Files', () => {
  const renderedTabs = [...workspaceRailDestinationsSource.matchAll(/<TabBtn id="([^"]+)"/g)]
    .map((match) => match[1]);
  // The Plan destination is additive and scoped to the repository, not to the
  // worktree. A plan belongs to a codebase, so gating the tab on this worktree
  // having started one hid the repository's plans in every other workspace.
  assert.deepEqual(renderedTabs, ['all', 'changes', 'sessions', 'plan']);
  assert.match(workspaceRightPanelHostSource, /<WorkspaceRailDestinations[\s\S]*?hasRepository=\{!!props\.repository\}/);
  assert.match(workspaceRailDestinationsSource, /\{hasRepository && <TabBtn id="plan"/);
  assert.doesNotMatch(workspaceRailDestinationsSource, /id="search"/);
  assert.match(workspaceRightPanelControllerSource, /useWorkspaceFileSearch\(\{ enabled: tab === 'all', filesVersion, rootPath \}\)/);
  assert.match(workspacePublicSource, /useWorkspaceFileSearch.*files\/useWorkspaceFileSearch/);
  assert.doesNotMatch(workspaceRightPanelControllerSource, /const \[query, setQuery\]/);
  assert.doesNotMatch(workspaceRightPanelControllerSource, /const SEARCH_DEBOUNCE_MS =/);
  assert.match(fileSearchSource, /if \(!enabled \|\| !rootPath \|\| !trimmedQuery\)/);
  assert.match(fileSearchSource, /window\.setTimeout\(\(\) => \{[\s\S]*?\}, SEARCH_DEBOUNCE_MS\)/);
  assert.match(fileSearchSource, /inspectedEntries > SEARCH_ENTRY_LIMIT \|\| results\.length >= SEARCH_RESULT_LIMIT/);
  assert.match(fileSearchSource, /let active = true;[\s\S]*?if \(!active\) return;/);
  assert.match(fileSearchSource, /setSearchScopePath\(null\);[\s\S]*?\}, \[filesVersion, rootPath\]\)/);
  assert.doesNotMatch(fileSearchSource, /shared\/ipc/);
  assert.match(fileSearchModelSource, /export const SEARCH_DEBOUNCE_MS = 160;/);
  assert.match(fileSearchModelSource, /export const SEARCH_ENTRY_LIMIT = 3_000;/);
  assert.match(fileSearchModelSource, /export const SEARCH_RESULT_LIMIT = 500;/);
  assert.match(fileSearchModelSource, /catch \{\s+return \(\) => false;/);
  assert.match(workspaceRightPanelFilesSource, /<WorkspaceFileSearchControls/);
  assert.match(workspaceRightPanelFilesSource, /\{tabIsFiles && <WorkspaceFileSearchControls/);
  assert.match(workspaceRightPanelFilesSource, /<WorkspaceFileSearchResults/);
  assert.doesNotMatch(workspaceRightPanelFilesSource, /const renderFileSearchControls =/);
  assert.doesNotMatch(workspaceRightPanelFilesSource, /const renderSearchResults =/);
  assert.match(workspaceFileSearchControlsSource, /aria-label="Search files"/);
  assert.match(workspaceFileSearchControlsSource, /aria-label="Toggle search details"/);
  assert.match(workspaceFileSearchResultsSource, /No files match your search\./);
  assert.match(workspaceFileSearchResultsSource, /Showing first \{SEARCH_RESULT_LIMIT\} matching files\./);
  assert.doesNotMatch(workspaceRightPanelHostSource, /\| 'review'|id="review"|CheckGlyph/);
});

test('the final Workspace rail owns its shell, destination header, and Plan/Review branch frames', () => {
  assert.match(consoleRightPanelRegionSource, /WorkspaceRightPanelHost as RightPanel/);
  assert.match(workspacePublicSource, /WorkspaceRightPanelHost.*right-panel\/WorkspaceRightPanelHost/);
  assert.match(workspaceRightPanelHostSource, /<WorkspaceRailShell[\s\S]*?<WorkspaceRailBranches/);
  assert.match(workspaceRightPanelHostSource, /<WorkspaceRightPanelPlans[\s\S]*?onPlanInspectorHostChange=\{props\.onPlanInspectorHostChange\}/);
  assert.match(workspaceRightPanelChangesSource, /<WorkspaceRailChangesBranch[\s\S]*?showingReview=\{changesView === 'ai_review'\}/);
  assert.match(workspaceRailShellSource, /Math\.min\(640, Math\.max\(260, window\.innerWidth - moveEvent\.clientX\)\)/);
  assert.match(workspaceRailShellSource, /root\.dataset\.resizing = 'true';[\s\S]*?delete root\.dataset\.resizing;/);
  assert.match(workspaceRailShellSource, /window\.removeEventListener\('pointermove', onMove\);[\s\S]*?document\.body\.style\.cursor = ''/);
  assert.match(workspaceRailPlanBranchSource, /aria-label="All plans"/);
  assert.match(workspaceRailPlanBranchSource, /ref=\{onInspectorHostChange\}/);
  assert.match(workspaceRailChangesBranchSource, /showingReview \? <div className="min-h-0 flex-1 overflow-y-auto">\{review\}<\/div> : files/);
});

test('the final Workspace rail reaches only final presentation owners', () => {
  for (const source of [
    workspaceRightPanelFilesSource,
    workspaceRightPanelChangesSource,
    workspaceRightPanelPlansSource,
    workspaceRightPanelControllerSource,
  ]) assert.doesNotMatch(source, /console\//);
  assert.match(workspaceRightPanelChangesSource, /reviewFindingGroupContext[\s\S]*features\/reviews\/public/);
  assert.doesNotMatch(reviewFindingContextSource, /console\/|shared\/ipc/);
  assert.match(reviewFindingContextSource, /These are reviewers' opinions, not verified defects/);
});

test('the final Plan inspector leaves the mounted Canvas rail portal and host handoff intact', () => {
  assert.match(planPanelSource, /<PlanInspectorRail[\s\S]*?ingestPlanProgress=\{execIngest\}/);
  assert.doesNotMatch(planInspectorRailSource, /createPortal|inspectorHost|from ['"]\.\/PlanRail\.js['"]/, 'the list inspector does not own the Canvas rail portal');
  assert.match(workspaceRightPanelPlansSource, /<WorkspaceRailPlanBranch[\s\S]*?onInspectorHostChange=\{onPlanInspectorHostChange\}/);
  assert.match(workspaceRightPanelPlansSource, /<PlanPanel repository=\{repository\}/);
  assert.match(planEditorPageSource, /const inspector = <PlanEditorInspector controller=\{controller\} \/>;/);
  assert.match(planEditorInspectorSource, /<PlanRail/);
  assert.match(planEditorPageSource, /\{props\.inspectorHost \? createPortal\(inspector, props\.inspectorHost\) : null\}/);
  assert.ok(
    planEditorPageSource.indexOf('<PlanEditorCanvas') < planEditorPageSource.indexOf('{props.inspectorHost ? createPortal(inspector, props.inspectorHost) : null}'),
    'the Canvas remains mounted in the center before its inspector rail is handed to the workspace host',
  );
});

test('the history destination uses the shared history glyph', () => {
  assert.match(iconsSource, /export const ConversationsGlyph: IconType = History;/);
  assert.doesNotMatch(iconsSource, /export const ConversationsGlyph: IconType = MessageSquare;/);
});

test('the right panel delegates stale-safe root and lazy folder reads to the Workspace file tree', () => {
  assert.match(workspaceRightPanelControllerSource, /useWorkspaceFileTree<IconManifest>\(\{ filesVersion, loadIconManifest, rootPath \}\)/);
  assert.match(workspacePublicSource, /useWorkspaceFileTree.*files\/useWorkspaceFileTree/);
  assert.doesNotMatch(workspaceRightPanelControllerSource, /const \[tree, setTree\]/);
  assert.doesNotMatch(workspaceRightPanelControllerSource, /const toggleFolder = async/);
  assert.match(fileTreeSource, /void loadIconManifest\(\)\.then\(\(manifest\) => \{ if \(active\) setIcons\(manifest\); \}\)/);
  assert.match(fileTreeSource, /setTree\(\[\]\);[\s\S]*?setTreeError\(null\);[\s\S]*?if \(!rootPath\)/);
  assert.match(fileTreeSource, /void readDirectory\(rootPath\)[\s\S]*?generation === treeGeneration\.current/);
  assert.match(fileTreeSource, /const toggleFolder = useCallback\(async \(folder: WorkspaceFileTreeNode\)/);
  assert.match(fileTreeSource, /if \(folder\.expanded\)[\s\S]*?if \(folder\.children\)/);
  assert.match(fileTreeSource, /const generation = treeGeneration\.current;[\s\S]*?const children = await readDirectory\(folder\.path\);[\s\S]*?if \(generation !== treeGeneration\.current\) return;/);
  assert.doesNotMatch(fileTreeSource, /shared\/ipc/);
  assert.match(fileTreeModelSource, /export function updateWorkspaceFileTreeNode/);
  assert.match(workspaceRightPanelFilesSource, /<WorkspaceFileTree/);
  assert.doesNotMatch(workspaceRightPanelFilesSource, /const renderNodes =/);
  assert.match(workspaceFileTreePresentationSource, /node\.expanded && \(/);
  assert.match(workspaceFileTreePresentationSource, /onKeyDown=\{\(event\) => onFileKeyDown\(event, node\)\}/);
  assert.match(workspaceFileTreePresentationSource, /Loading files/);
});

test('the right panel delegates guarded workspace-entry actions to the Workspace feature', () => {
  assert.match(workspaceRightPanelControllerSource, /useWorkspaceEntryActions\(\{[\s\S]*?activeThread: thread,[\s\S]*?filesVersion,[\s\S]*?onWorkspaceEntryRenamed,[\s\S]*?onWorkspaceEntryTrashed,[\s\S]*?onWorkspaceFilesChanged,[\s\S]*?rootPath,[\s\S]*?\}\)/);
  assert.match(workspacePublicSource, /useWorkspaceEntryActions.*files\/useWorkspaceEntryActions/);
  assert.match(workspaceEntryActionsSource, /if \(!entryStatus\(target\.path\)\.agentIsEditing\) return true;[\s\S]*?Finish the current document task before changing this item\./);
  assert.match(workspaceEntryActionsSource, /await renameWorkspaceEntry\(activeThread\.id, nameDialog\.target\.path, name\);[\s\S]*?onWorkspaceEntryRenamed\?\.\(nameDialog\.target\.path, entry\)/);
  assert.match(workspaceEntryActionsSource, /await trashWorkspaceEntry\(activeThread\.id, trashTarget\.path\);[\s\S]*?onWorkspaceEntryTrashed\?\.\(trashTarget\.path\);[\s\S]*?setTrashTarget\(null\);[\s\S]*?onWorkspaceFilesChanged\?\.\(\)/);
  assert.match(workspaceEntryActionsSource, /await createWorkspaceEntry\(activeThread\.id, nameDialog\.parentPath, name, nameDialog\.mode === 'file' \? 'file' : 'folder'\)/);
  assert.match(workspaceEntryActionsSource, /case 'copy': if \(activeThread\) void copyWorkspaceEntry\(activeThread\.id, target\.path\)\.catch\(showFileActionError\); return;/);
  assert.match(workspaceEntryActionsSource, /case 'reveal': if \(activeThread\) void revealWorkspaceEntry\(activeThread\.id, target\.path\)\.catch\(showFileActionError\); return;/);
  assert.match(workspaceEntryActionsSource, /setFileMenuTarget\(null\);[\s\S]*?setNameDialog\(null\);[\s\S]*?setTrashTarget\(null\);[\s\S]*?setFileActionError\(null\);[\s\S]*?\}, \[filesVersion, rootPath\]\)/);
  assert.match(workspaceEntryActionsSource, /if \(!fileActionBusy\) \{ setNameDialog\(null\); setFileActionError\(null\); \}/);
  assert.match(workspaceEntryActionsSource, /if \(!fileActionBusy\) \{ setTrashTarget\(null\); setFileActionError\(null\); \}/);
  assert.match(workspaceEntryActionsSource, /setFileActionBusy\(true\);[\s\S]*?setFileActionError\(null\);/);
  assert.doesNotMatch(workspaceEntryActionsSource, /shared\/ipc/);
  assert.match(workspaceEntryActionsModelSource, /export function parentWorkspaceEntryDirectory/);
});

test('Agent sessions does not repeat the destination name inside the pane', () => {
  // The rail already labels this destination in its tab strip. A second
  // heading would be chrome competing with itself in a narrow column.
  assert.doesNotMatch(agentSessionsSource, /<h2[^>]*>\s*\{?COPY\.destination/);
  assert.doesNotMatch(agentSessionsSource, />Agent sessions</);
  assert.match(agentSessionsSource, /uppercase tracking-\[|/);
  assert.match(workspaceRightPanelSessionsSource, /from '\.\/agent-sessions\/public\.js'/);
});

test('a session row performs its primary action in one activation', () => {
  // The row itself is the button. Reopening must not be hidden behind a
  // disclosure that the list it replaced never required. Date groups do
  // collapse, so the assertion is scoped to the row.
  assert.match(agentSessionsListSource, /<AgentSessionRow/);
  assert.match(agentSessionRowSource, /onClick=\{resumable \? onActivate : continuable \? onContinue : undefined\}/);
  assert.doesNotMatch(
    agentSessionRowSource.slice(agentSessionRowSource.indexOf('export function AgentSessionRow')),
    /aria-expanded/,
  );
});

test('file and diff loading never stringify structured native errors', () => {
  assert.match(openWorkspaceFileSource, /error: errorMessage\(error\)/);
  assert.doesNotMatch(openWorkspaceFileSource, /String\(error\)/);
  assert.match(openWorkspaceDiffSource, /error: errorMessage\(error\)/);
  assert.doesNotMatch(openWorkspaceDiffSource, /String\(error\)/);
});

test('change rows render one semantic status without line-delta counters', () => {
  assert.match(workspaceRightPanelChangesSource, /visibleStatus=\{visibleGitStatus\}/);
  assert.match(workspaceChangesGroupSource, /visibleStatus\(change\.status\)/);
  assert.doesNotMatch(workspaceChangesGroupSource, /change\.additions|change\.deletions/);
  assert.match(workspaceChangesModelSource, /source: 'unsaved' as const/);
  assert.match(workspaceChangesModelSource, /\.filter\(\(change\) => !unsavedPaths\.has\(change\.path\)\)/);
});

test('the visible Changes pane delegates bounded working-tree revalidation to Workspace', () => {
  assert.match(workspaceRightPanelControllerSource, /useWorkspaceGitChanges\(\{ changesVersion, enabled: tab === 'changes', rootPath \}\)/);
  assert.match(workspacePublicSource, /useWorkspaceGitChanges.*changes\/useWorkspaceGitChanges/);
  assert.match(workspaceGitChangesSource, /setChanges\(\[\]\);[\s\S]*?setChangesError\(null\);[\s\S]*?\}, \[rootPath\]\)/);
  assert.match(workspaceGitChangesSource, /if \(!rootPath \|\| !enabled\) \{[\s\S]*?setChangesLoading\(false\);/);
  assert.match(workspaceGitChangesSource, /intervalMs: GIT_REFRESH_INTERVAL_MS/);
  assert.match(workspaceGitChangesSource, /if \(document\.hidden\) controller\.pause\(\)/);
  assert.match(workspaceGitChangesSource, /window\.removeEventListener\('focus', onFocus\);[\s\S]*?controller\.dispose\(\)/);
  assert.match(gitStatusRefreshSource, /if \(!active \|\| disposed \|\| inFlight \|\| !pending\) return;/);
  assert.match(gitStatusRefreshSource, /requestGeneration === generation/);
  assert.doesNotMatch(workspaceGitChangesSource, /shared\/ipc/);
  assert.match(workspaceRightPanelChangesSource, /<WorkspaceChangesFileList/);
  assert.match(workspaceChangesListSource, /aria-label="Refresh working tree"/);
});
