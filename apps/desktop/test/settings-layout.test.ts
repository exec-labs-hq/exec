/**
 * Contract tests for the settings surface.
 *
 * These assert the decisions that are easy to undo by accident during a later
 * restyle: the rail is a vertical tablist, the agents pane opens as a list, the
 * shared primitives own the row vocabulary, and the deleted permissions
 * placeholder does not come back.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');

const settingsPage = read('../ui/features/settings/components/SettingsOverlay.tsx');
const settingsNavigation = read('../ui/features/settings/components/SettingsNavigation.tsx');
const settingsSections = read('../ui/features/settings/components/SettingsSectionContent.tsx');
const settingsRoutes = read('../ui/features/settings/model/routes.ts');
const settingsPublic = read('../ui/features/settings/public.ts');
const agentsPage = read('../ui/features/settings/agents/AgentSettingsPage.tsx');
const agentsController = read('../ui/features/settings/agents/hooks/useManagedAgentSettings.ts');
const agentsList = read('../ui/features/settings/agents/components/ManagedAgentSettingsList.tsx');
const agentsDetail = read('../ui/features/settings/agents/components/ManagedAgentSettingsDetail.tsx');
const agentsConfiguration = read('../ui/features/settings/agents/components/ManagedAgentConfiguration.tsx');
const terminalAgentsPage = read('../ui/features/settings/agents/components/TerminalAgentSettings.tsx');
const skillsPage = read('../ui/features/settings/skills/SkillsSettingsPage.tsx');
const orchestrationPage = read('../ui/features/settings/orchestration/OrchestrationSettingsPage.tsx');
const agentsSource = [agentsPage, agentsController, agentsList].join('\n');
const agentsViewSource = [agentsList, agentsDetail, agentsConfiguration].join('\n');
const privacyPage = read('../ui/features/settings/components/PrivacyDataSettingsPage.tsx');
const privacyController = read('../ui/features/settings/components/usePrivacyDataSettings.ts');
const privacySource = [privacyPage, privacyController].join('\n');
const permissionsPage = read('../ui/features/settings/components/PermissionsSettingsPage.tsx');
const orchestrationGroup = read('../ui/features/settings/orchestration/OrchestrationSettingsGroup.tsx');
const teamLoopsSection = read('../ui/features/settings/general/components/TeamLoopsSection.tsx');
const loopsPublic = read('../ui/features/loops/public.ts');
const generalPage = read('../ui/features/settings/general/GeneralSettingsPage.tsx');
const generalAccount = read('../ui/features/settings/general/components/AccountSettingsGroup.tsx');
const generalWorkspace = read('../ui/features/settings/general/components/WorkspaceGeneralSection.tsx');
const generalMembers = read('../ui/features/settings/general/components/WorkspaceMembersSection.tsx');
const primitives = read('../ui/features/settings/primitives/components/SettingsSection.tsx');
const primitiveButton = read('../ui/features/settings/primitives/components/SettingsButton.tsx');
const primitiveInput = read('../ui/features/settings/primitives/components/SettingsInput.tsx');
const primitiveSegmented = read('../ui/features/settings/primitives/components/SettingsSegmented.tsx');
const primitiveSources = [
  primitives,
  primitiveButton,
  primitiveInput,
  primitiveSegmented,
  read('../ui/features/settings/primitives/components/SettingsRows.tsx'),
  read('../ui/features/settings/primitives/components/SettingsStatus.tsx'),
].join('\n');
const consoleRouteContent = read('../ui/app/console/composition/ConsoleRouteContent.tsx');
const consoleFeatureRoutes = read('../ui/app/console/composition/ConsoleFeatureRoutes.tsx');
const consoleOverlayRegion = read('../ui/app/console/composition/ConsoleOverlayRegion.tsx');
const consoleShellRegion = read('../ui/app/console/composition/ConsoleShellRegion.tsx');
const memoryRouteScreen = read('../ui/features/memory/screens/MemoryRouteScreen.tsx');
const consoleNavigation = read('../ui/app/console/navigation/useConsoleNavigation.ts');
const consoleTitleBar = read('../ui/app/console/shell/ConsoleTitleBar.tsx');

test('the settings rail is a vertical tablist that keyboard users can traverse', () => {
  assert.match(settingsNavigation, /role="tablist"/);
  assert.match(settingsNavigation, /aria-orientation="vertical"/);
  for (const key of ['ArrowDown', 'ArrowUp', 'Home', 'End']) {
    assert.match(settingsNavigation, new RegExp(`'${key}'`), `the rail must handle ${key}`);
  }
});

test('every settings route still resolves to exactly one section', () => {
  for (const [route, tab] of [
    ['settings', 'general'],
    ['voice', 'voice'],
    ['perms', 'permissions'],
    ['skills', 'skills'],
    ['settings:orchestration', 'orchestration'],
    ['settings:privacy', 'privacy'],
  ]) {
    assert.match(settingsRoutes, new RegExp(`'${route}'`), `route ${route} must stay mapped`);
    assert.match(settingsRoutes, new RegExp(`'${tab}'`), `tab ${tab} must stay reachable`);
  }
});

test('settings is a full-window page, not a pane inside the workspace', () => {
  // The workspace column must not render settings, or the repository rail and
  // tab bar would frame a surface they have nothing to do with.
  assert.doesNotMatch(consoleRouteContent, /<SettingsPage/);
  assert.match(consoleFeatureRoutes, /visible: !\(routeState\.isHome \|\| routeState\.isLive \|\| routeState\.isSettingsRoute/);
  assert.match(memoryRouteScreen, /hidden=\{!visible\}/);
  assert.match(consoleOverlayRegion, /<SettingsOverlay[\s\S]*?visible=\{routeState\.isSettingsRoute && !coreUnavailable\}/);
  assert.match(settingsPage, /className="fixed inset-0 z-\[70\] pt-9"/);
  assert.match(settingsPage, /if \(!visible\) return null/);
});

test('the settings page is dismissible and keeps the workspace mounted', () => {
  assert.match(consoleOverlayRegion, /onClose=\{shell\.closeSettings\}/);
  assert.match(consoleNavigation, /const closeSettings = useCallback/);
  // Back, not a hard route reset: the surface the user came from must return.
  assert.match(consoleNavigation, /if \(canBack\) \{\s*goBack\(\);/);
  assert.match(settingsPage, /event\.key !== 'Escape'/);
  // A dialog above the page owns Escape first.
  assert.match(settingsPage, /dialog\[open\]/);
});

test('the window chrome carries the close control, and the page has no bar', () => {
  // The chrome gear becomes the close button while settings is open. A bar inside
  // the page could only repeat it, and an empty one left 36px of dead space.
  assert.match(consoleTitleBar, /aria-label=\{settingsActive \? 'Close settings' : 'Settings'\}/);
  assert.match(consoleTitleBar, /onClick=\{onToggleSettings\}/);
  assert.match(consoleShellRegion, /<ConsoleTitleBar[\s\S]*?settingsActive=\{routeState\.isSettingsRoute\}[\s\S]*?onToggleSettings=\{\(\) => \(routeState\.isSettingsRoute \? shell\.closeSettings\(\) : shell\.navigate\('settings'\)\)\}/);
  assert.doesNotMatch(settingsPage, /<header/);
  assert.doesNotMatch(settingsPage, /Close settings/);
});

test('models is not a settings section and a stale models route degrades', () => {
  // A model belongs to its coding agent and is chosen per conversation, so the
  // section could only restate what Agents and the composer already own.
  assert.doesNotMatch(settingsRoutes, /'models'/);
  assert.doesNotMatch(settingsNavigation, /label: 'Models'/);
  // Unknown `settings:<tab>` values fall back rather than rendering an empty pane.
  assert.match(
    settingsRoutes,
    /SETTINGS_TAB_IDS\.includes\(tab as SettingsTab\) \? tab as SettingsTab : 'general'/,
  );
});

test('the agents pane opens as a list rather than guessing an agent', () => {
  // `items[0]` used to be selected on load, which opened whichever agent
  // happened to sort first.
  assert.doesNotMatch(agentsSource, /items\[0\]/);
  assert.match(agentsController, /const \[selectedId, setSelectedId\] = useState<string \| null>\(null\)/);
});

test('the agents list filters, because custom terminal agents are unbounded', () => {
  // This inverts an earlier rule deliberately. While the page listed only a
  // fixed set of integrations, a search box was a control to read past. Feature
  // 2026-09-07-chat-and-terminal-agents lets a person define their own terminal
  // agents, so the catalog no longer has a ceiling.
  assert.match(agentsList, /Filter agents/);
  assert.match(agentsList, /visibleInventory\.map\(\(item\) =>/);
  // One filter drives both sections, so they cannot disagree about what matches.
  assert.match(agentsPage, /<TerminalAgentSettings[\s\S]*?filter=\{managedAgents\.filter\}/);
});

test('the two agent experiences use the approved product names', () => {
  assert.match(agentsList, /title="Managed agents"/);
  assert.match(terminalAgentsPage, /title="Terminal agents"/);
  assert.doesNotMatch(agentsViewSource, /title="Chat agents"/);
});

test('orchestration owns delegation and worker roles while Skills remains its own settings destination', () => {
  assert.match(settingsNavigation, /id: 'orchestration', label: 'Orchestration'/);
  assert.match(settingsSections, /case 'orchestration': return <OrchestrationSettingsPage \/>;/);
  assert.match(orchestrationPage, /<OrchestrationSettingsGroup \/>/);
  assert.match(orchestrationPage, /<WorkerRolesSettingsGroup \/>/);
  assert.doesNotMatch(agentsPage, /<OrchestrationSettingsGroup \/>|<WorkerRolesSettingsGroup \/>/);
  assert.match(settingsNavigation, /id: 'skills', label: 'Skills'/);
  assert.doesNotMatch(settingsNavigation, /label: 'Skills & Workers'/);
  assert.match(settingsSections, /case 'skills': return <SkillsSettingsPage \/>;/);
  assert.match(skillsPage, /title="Skills"/);
});

test('MCP configuration is not advertised before a certified delivery path exists', () => {
  assert.doesNotMatch(settingsNavigation, /id: 'mcp', label: 'MCP servers'/);
  assert.doesNotMatch(settingsSections, /case 'mcp':/);
  assert.doesNotMatch(settingsRoutes, /'mcp'/);
});

test('terminal agents are visually separated from the managed catalog', () => {
  assert.match(
    agentsPage,
    /<div className="pt-2">\s*<TerminalAgentSettings/,
    'the second top-level catalog needs more separation than an ordinary settings group',
  );
});

test('settings section headings use sentence case', () => {
  assert.match(
    primitives,
    /<h2[^>]*className="type-hint normal-case tracking-normal text-muted-foreground"/,
  );
});

test('adding a terminal agent has a visible path back to the terminal agent list', () => {
  assert.match(terminalAgentsPage, /Back to terminal agents/);
  assert.match(terminalAgentsPage, /if \(adding\)[\s\S]*?onClick=\{closeAdding\}/);
});

test('the agents pane keeps its reviewed failure copy', () => {
  for (const message of [
    'Could not refresh coding agents. Try again.',
    'Finish setting up this coding agent, then try enabling it again.',
    'Could not disable this coding agent. Try again.',
    'Could not open this agent configuration. Try again.',
    'Enter the absolute path to the agent executable.',
    'Could not update this agent executable. Check the path and try again.',
    'Enter an API key.',
    'Could not update this agent API key. Try again.',
    'Could not start this agent sign-in. Try again.',
  ]) {
    assert.ok(agentsController.includes(message), `missing error copy: ${message}`);
  }
});

test('every settings section is built from the shared primitives', () => {
  for (const [name, source, primitivePort] of [
    ['agents', agentsViewSource, /primitives\/public\.js/],
    ['privacy', privacyPage, /primitives\/public\.js/],
    ['permissions', permissionsPage, /primitives\/public\.js/],
  ] as const) {
    assert.match(source, primitivePort, `${name} must use the shared primitives`);
    assert.match(source, /SettingsRow/, `${name} must use the shared row`);
  }
  assert.match(settingsSections, /primitives\/public\.js/);
});

test('the primitives stay presentational', () => {
  // A styling file that reaches for IPC can change behaviour during a restyle.
  assert.doesNotMatch(primitiveSources, /shared\/ipc/);
  assert.doesNotMatch(primitiveSources, /invoke/);
});

test('final Settings primitives retain the control contract', () => {
  assert.match(primitiveButton, /disabled=\{disabled \|\| busy\}/);
  assert.match(primitiveButton, /<LoadingIndicator label=\{busyLabel \?\? label\}/);
  assert.match(primitiveInput, /value=\{value\}/);
  assert.match(primitiveInput, /onChange=\{\(event\) => onChange\(event\.target\.value\)\}/);
  assert.match(primitiveInput, /\{\.\.\.\(onKeyDown \? \{ onKeyDown \} : \{\}\)\}/);
  assert.match(primitiveSegmented, /role="radiogroup"/);
  assert.match(primitiveSegmented, /role="radio"/);
  assert.match(primitiveSegmented, /aria-checked=\{active\}/);
  assert.doesNotMatch(primitiveSources, /console\//);
});

test('Privacy & Data uses typed workspace and privacy owners directly', () => {
  assert.match(privacyController, /from '..\/..\/..\/entities\/workspace\/model\/workspace\.js';/);
  assert.match(privacyController, /from '..\/..\/..\/entities\/workspace\/model\/sharing\.js';/);
  assert.match(privacyController, /from '..\/..\/..\/platform\/tauri\/privacy\.js';/);
  assert.match(privacyController, /from '..\/..\/..\/platform\/tauri\/projects\/workspace\.js';/);
  assert.doesNotMatch(privacySource, /shared\/ipc/);
});

test('permissions make an initial native read and never derive status from Voice events', () => {
  assert.match(permissionsPage, /permissionStatus\(\)/);
  assert.match(permissionsPage, /PermissionSnapshot/);
  assert.doesNotMatch(permissionsPage, /PermsChangedPayload/);
  assert.doesNotMatch(permissionsPage, /PermissionsSettingsPage\(\{ perms \}/);
  assert.match(permissionsPage, /'Granted'/);
  assert.match(permissionsPage, /'Not granted'/);
  assert.match(permissionsPage, /"Couldn't verify"/);
  assert.match(permissionsPage, /requestPermissionSetup/);
});

test('the standalone permission snapshot, not Computer use readiness, decides whether system access exists here', () => {
  assert.match(permissionsPage, /permissions\?\.platform === 'unsupported'/);
  assert.doesNotMatch(permissionsPage, /readiness\?\.platform === 'unsupported'/);
});

test('Retry re-reads permission state and never turns an unknown state into a permission prompt', () => {
  assert.match(permissionsPage, /if \(state === null \|\| state === 'unknown'\) \{\s*void refreshPermissions\(\);/);
  assert.match(permissionsPage, /void setup\(grant\.id\);/);
});

test('Settings consumes final Notifications, Permissions, Orchestration, and Loops ports', () => {
  assert.match(settingsSections, /from '..\/..\/notifications\/public\.js';/);
  assert.match(settingsNavigation, /from '..\/..\/notifications\/public\.js';/);
  assert.match(orchestrationGroup, /from '..\/..\/orchestration\/public\.js';/);
  assert.match(orchestrationGroup, /from '..\/primitives\/public\.js';/);
  assert.match(teamLoopsSection, /from '..\/..\/..\/loops\/public\.js';/);
  assert.match(loopsPublic, /runStatusMeta/);
  assert.doesNotMatch(
    [settingsSections, settingsNavigation, permissionsPage, orchestrationGroup, teamLoopsSection].join('\n'),
    /console\/(?:notifications|settings|orchestration|loops)/,
  );
});

test('General reads the account from Clerk and never stores it', () => {
  assert.match(generalAccount, /useUser/);
  assert.match(generalAccount, /openUserProfile/);
  assert.match(generalAccount, /signOut/);
  // Account fields belong to Clerk. A local copy here would drift from the
  // identity the native services are synchronized against.
  assert.doesNotMatch(generalAccount, /useState/);
  assert.doesNotMatch(generalAccount, /localStorage/);
});

test('General degrades instead of claiming an account it has not loaded', () => {
  assert.match(generalAccount, /if \(!isLoaded\)/);
  assert.match(generalAccount, /if \(!isSignedIn \|\| !user\)/);
});

test('General consolidates account and team workspace settings without stale copy', () => {
  assert.doesNotMatch(generalPage, /Shared workspaces are on the way/);
  assert.match(generalWorkspace, /title="Workspace"/);
  assert.match(generalMembers, /title="Members"/);
  assert.match(settingsNavigation, /id: 'general', label: 'General'/);
});

test('General is owned by the final Settings feature', () => {
  assert.match(generalPage, /AccountSettingsGroup/);
  assert.match(generalPage, /WorkspaceGeneralSection/);
});

test('the replaced permissions placeholder does not come back', () => {
  assert.doesNotMatch(settingsSections, /PermsPage/);
});

test('notifications is integrated as a first-class settings tab', () => {
  assert.match(settingsSections, /NotificationsPage/);
  assert.match(settingsNavigation, /id: 'notifications', label: 'Notifications'/);
  assert.match(settingsRoutes, /case 'notifications': return 'settings:notifications';/);
  assert.match(settingsRoutes, /case 'notifications': return 'notifications';/);
  assert.match(consoleShellRegion, /shell\.navigate\('settings:notifications'\)/);
});

test('the final Settings port exposes the active surface and route helpers', () => {
  assert.match(settingsPublic, /SettingsOverlay/);
  assert.match(settingsPublic, /routeForSettingsTab, settingsTabForRoute/);
  assert.match(settingsPage, /<SettingsNavigation activeTab=\{activeTab\} onTabChange=\{onTabChange\} \/>/);
  assert.match(settingsPage, /<SettingsSectionContent activeTab=\{activeTab\} usage=\{usage\} onOpenNotification=\{handleOpenNotification\} \/>/);
});
