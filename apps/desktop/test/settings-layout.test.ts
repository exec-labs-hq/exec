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
    ['skills', 'agents'],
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

test('the agents list has no filter field for a bounded inventory', () => {
  // Supported agents are a fixed, on-screen set. A search box would only be a
  // control to read past on the way to a row that is already visible.
  assert.doesNotMatch(agentsPage, /Filter agents/);
  assert.doesNotMatch(agentsPage, /SearchGlyph/);
  // The list renders the inventory itself, with no filtered copy to drift from it.
  assert.match(agentsPage, /inventory\.map\(\(item\) =>/);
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

test('permissions report unknown state as unknown, never as denied', () => {
  assert.match(permissionsPage, /granted == null/);
  assert.match(permissionsPage, /'Checking'/);
  assert.match(permissionsPage, /openPermission/);
});

test('General reads the account from Clerk and never stores it', () => {
  assert.match(generalPage, /useUser/);
  assert.match(generalPage, /openUserProfile/);
  assert.match(generalPage, /signOut/);
  // Account fields belong to Clerk. A local copy here would drift from the
  // identity the native services are synchronized against.
  assert.doesNotMatch(generalPage, /useState/);
  assert.doesNotMatch(generalPage, /localStorage/);
});

test('General degrades instead of claiming an account it has not loaded', () => {
  assert.match(generalPage, /if \(!isLoaded\)/);
  assert.match(generalPage, /if \(!isSignedIn \|\| !user\)/);
});

test('General does not duplicate the real Team destination with stale future copy', () => {
  assert.doesNotMatch(generalPage, /Shared workspaces are on the way/);
  assert.doesNotMatch(generalPage, /title="Team"/);
  assert.match(settingsPage, /id: 'workspace', label: 'Team'/);
});

test('the replaced permissions placeholder does not come back', () => {
  assert.doesNotMatch(pages, /PermsPage/);
  assert.doesNotMatch(pages, /PermRow/);
  assert.doesNotMatch(settingsPage, /PermsPage/);
});
