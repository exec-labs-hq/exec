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

const settingsPage = read('../ui/console/SettingsPage.tsx');
const agentsPage = read('../ui/console/AgentSettingsPage.tsx');
const skillsPage = read('../ui/console/SkillsSettingsPage.tsx');
const privacyPage = read('../ui/console/PrivacyDataSettingsPage.tsx');
const permissionsPage = read('../ui/console/settings/PermissionsSettingsPage.tsx');
const generalPage = read('../ui/console/settings/GeneralSettingsPage.tsx');
const primitives = read('../ui/console/settings/SettingsPrimitives.tsx');
const pages = read('../ui/console/Pages.tsx');
const consoleMain = read('../ui/console/main.tsx');

test('the settings rail is a vertical tablist that keyboard users can traverse', () => {
  assert.match(settingsPage, /role="tablist"/);
  assert.match(settingsPage, /aria-orientation="vertical"/);
  for (const key of ['ArrowDown', 'ArrowUp', 'Home', 'End']) {
    assert.match(settingsPage, new RegExp(`'${key}'`), `the rail must handle ${key}`);
  }
});

test('every settings route still resolves to exactly one section', () => {
  for (const [route, tab] of [
    ['settings', 'general'],
    ['voice', 'voice'],
    ['perms', 'permissions'],
    ['skills', 'skills'],
    ['settings:privacy', 'privacy'],
  ]) {
    assert.match(settingsPage, new RegExp(`'${route}'`), `route ${route} must stay mapped`);
    assert.match(settingsPage, new RegExp(`'${tab}'`), `tab ${tab} must stay reachable`);
  }
});

test('settings is a full-window page, not a pane inside the workspace', () => {
  // The workspace column must not render settings, or the repository rail and
  // tab bar would frame a surface they have nothing to do with.
  const workspaceSection = consoleMain.slice(
    consoleMain.indexOf('hidden={isHome || isLive'),
    consoleMain.indexOf('{/* Settings is a page'),
  );
  assert.doesNotMatch(workspaceSection, /<SettingsPage/);
  assert.match(consoleMain, /hidden=\{isHome \|\| isLive \|\| isSettingsRoute/);
  assert.match(consoleMain, /isSettingsRoute && !coreUnavailable/);
  assert.match(consoleMain, /className="fixed inset-0 z-\[70\] pt-9"/);
});

test('the settings page is dismissible and keeps the workspace mounted', () => {
  assert.match(consoleMain, /onClose=\{closeSettings\}/);
  assert.match(consoleMain, /const closeSettings = useCallback/);
  // Back, not a hard route reset: the surface the user came from must return.
  assert.match(consoleMain, /if \(canBack\) \{\s*goBack\(\);/);
  assert.match(settingsPage, /event\.key !== 'Escape'/);
  // A dialog above the page owns Escape first.
  assert.match(settingsPage, /dialog\[open\]/);
});

test('the window chrome carries the close control, and the page has no bar', () => {
  // The chrome gear becomes the close button while settings is open. A bar inside
  // the page could only repeat it, and an empty one left 36px of dead space.
  assert.match(consoleMain, /aria-label=\{isSettingsRoute \? 'Close settings' : 'Settings'\}/);
  assert.match(consoleMain, /isSettingsRoute \? closeSettings\(\) : navigate\('settings'\)/);
  assert.doesNotMatch(settingsPage, /<header/);
  assert.doesNotMatch(settingsPage, /Close settings/);
});

test('models is not a settings section and a stale models route degrades', () => {
  // A model belongs to its coding agent and is chosen per conversation, so the
  // section could only restate what Agents and the composer already own.
  assert.doesNotMatch(settingsPage, /'models'/);
  assert.doesNotMatch(settingsPage, /label: 'Models'/);
  // Unknown `settings:<tab>` values fall back rather than rendering an empty pane.
  assert.match(
    settingsPage,
    /TABS\.some\(\(candidate\) => candidate\.id === tab\) \? tab as SettingsTab : 'general'/,
  );
});

test('the agents pane opens as a list rather than guessing an agent', () => {
  // `items[0]` used to be selected on load, which opened whichever agent
  // happened to sort first.
  assert.doesNotMatch(agentsPage, /items\[0\]/);
  assert.match(agentsPage, /const \[selectedId, setSelectedId\] = useState<string \| null>\(null\)/);
});

test('the agents list filters, because custom terminal agents are unbounded', () => {
  // This inverts an earlier rule deliberately. While the page listed only a
  // fixed set of integrations, a search box was a control to read past. Feature
  // 2026-09-07-chat-and-terminal-agents lets a person define their own terminal
  // agents, so the catalog no longer has a ceiling.
  assert.match(agentsPage, /Filter agents/);
  assert.match(agentsPage, /visibleInventory\.map\(\(item\) =>/);
  // One filter drives both sections, so they cannot disagree about what matches.
  assert.match(agentsPage, /<TerminalAgentSettings[\s\S]*?filter=\{filter\}/);
});

test('the two agent experiences use the approved product names', () => {
  assert.match(agentsPage, /title="Managed agents"/);
  const terminal = read('../ui/console/TerminalAgentSettings.tsx');
  assert.match(terminal, /title="Terminal agents"/);
  assert.doesNotMatch(agentsPage, /title="Chat agents"/);
});

test('worker roles live with agents and skills remain their own settings destination', () => {
  assert.match(settingsPage, /id: 'skills', label: 'Skills'/);
  assert.doesNotMatch(settingsPage, /label: 'Skills & Workers'/);
  assert.match(settingsPage, /case 'skills':\s*return <SkillsSettingsPage \/>;/);
  assert.match(agentsPage, /<WorkerRolesSettingsGroup \/>/);
  assert.match(skillsPage, /title="Skills"/);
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
  const terminal = read('../ui/console/TerminalAgentSettings.tsx');
  assert.match(terminal, /Back to terminal agents/);
  assert.match(terminal, /if \(adding\)[\s\S]*?onClick=\{closeEditor\}/);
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
    assert.ok(agentsPage.includes(message), `missing error copy: ${message}`);
  }
});

test('every settings section is built from the shared primitives', () => {
  for (const [name, source] of [['agents', agentsPage], ['privacy', privacyPage], ['permissions', permissionsPage]] as const) {
    assert.match(source, /SettingsPrimitives\.js/, `${name} must use the shared primitives`);
    assert.match(source, /SettingsRow/, `${name} must use the shared row`);
  }
  assert.match(settingsPage, /SettingsPrimitives\.js/);
});

test('the primitives stay presentational', () => {
  // A styling file that reaches for IPC can change behaviour during a restyle.
  assert.doesNotMatch(primitives, /shared\/ipc/);
  assert.doesNotMatch(primitives, /invoke/);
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

test('General reads the account from Clerk and never stores it', () => {
  assert.match(generalPage, /useUser/);
  assert.match(generalPage, /openUserProfile/);
  assert.match(generalPage, /signOut/);
  // Account fields belong to Clerk. A local copy here would drift from the
  // identity the native services are synchronized against.
  const accountGroup = generalPage.slice(
    generalPage.indexOf('function AccountGroup'),
    generalPage.indexOf('function GeneralSection'),
  );
  assert.doesNotMatch(accountGroup, /useState/);
  assert.doesNotMatch(generalPage, /localStorage/);
});

test('General degrades instead of claiming an account it has not loaded', () => {
  assert.match(generalPage, /if \(!isLoaded\)/);
  assert.match(generalPage, /if \(!isSignedIn \|\| !user\)/);
});

test('General consolidates account and team workspace settings without stale copy', () => {
  assert.doesNotMatch(generalPage, /Shared workspaces are on the way/);
  assert.match(generalPage, /title="Workspace"/);
  assert.match(generalPage, /title="Members"/);
  assert.match(settingsPage, /id: 'general', label: 'General'/);
});

test('the replaced permissions placeholder does not come back', () => {
  assert.doesNotMatch(pages, /PermsPage/);
  assert.doesNotMatch(pages, /PermRow/);
  assert.doesNotMatch(settingsPage, /PermsPage/);
});

test('notifications is integrated as a first-class settings tab', () => {
  assert.match(settingsPage, /NotificationsPage/);
  assert.match(settingsPage, /id: 'notifications', label: 'Notifications'/);
  assert.match(settingsPage, /case 'notifications': return 'settings:notifications';/);
  assert.match(settingsPage, /case 'notifications': return 'notifications';/);
  assert.match(consoleMain, /settings:notifications/);
});
