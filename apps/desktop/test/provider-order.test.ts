import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const entrySource = readFileSync(
  new URL('../ui/app/console/entry.tsx', import.meta.url),
  'utf8',
);
const authRootSource = readFileSync(
  new URL('../ui/app/console/providers/ConsoleAuthRoot.tsx', import.meta.url),
  'utf8',
);
const accountLoopsSource = readFileSync(
  new URL('../ui/app/console/providers/AccountLoopsBoundary.tsx', import.meta.url),
  'utf8',
);
const reloadSource = readFileSync(
  new URL('../ui/app/console/providers/ReloadOnAuthSessionChange.tsx', import.meta.url),
  'utf8',
);
const bootstrapSource = readFileSync(
  new URL('../ui/app/console/bootstrap.ts', import.meta.url),
  'utf8',
);

function section(source: string, startMarker: string, endMarker: string): string {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, `missing source section: ${startMarker}`);
  return source.slice(start, end);
}

function assertInOrder(source: string, markers: readonly string[], label: string): void {
  let previous = -1;
  for (const marker of markers) {
    const index = source.indexOf(marker, previous + 1);
    assert.ok(index > previous, `${label} must place ${marker} after its predecessor`);
    previous = index;
  }
}

test('the console mount and signed-in provider tree preserve their exact order', () => {
  const mount = section(entrySource.slice(entrySource.lastIndexOf('<ThemeProvider>')), '<ThemeProvider>', '</ThemeProvider>');
  assertInOrder(mount, [
    '<ThemeProvider>',
    '<ConsoleFallback>',
    '<NavigationGuardProvider>',
    '<ConsoleAuthRoot>',
  ], 'outer provider tree');

  assertInOrder(authRootSource, [
    '<ReloadOnAuthSessionChange />',
    '<TauriClerkProvider',
    '<ClerkSessionBridge continuous />',
    '<Show when="signed-in">',
    '<OrganizationProvider>',
    '<OrganizationGate>',
    '<AccountLoopsBoundary>',
    '<OrchestrationProvider>',
    '<NotificationProvider>',
    '{children}',
  ], 'signed-in provider tree');
  assert.match(authRootSource, /signInFallbackRedirectUrl="\/auth\/"/);
  assert.match(accountLoopsSource, /from '@clerk\/react'/);
  assert.match(accountLoopsSource, /const \{user\} = useUser\(\);/);
  assert.match(accountLoopsSource, /<LoopsProvider userId=\{user\?\.id \?\? null\}>\{children\}<\/LoopsProvider>/);
  assert.doesNotMatch(accountLoopsSource, /<(?:div|main|section)[\s>]/);
  assert.match(entrySource, /<ConsoleAuthRoot>\s*<ExecConsoleApp \/>\s*<\/ConsoleAuthRoot>/);

  const signedIn = authRootSource.match(
    /<Show when="signed-in">(?<content>[\s\S]*?)<\/Show>/,
  )?.groups?.content;
  assert.ok(signedIn, 'the signed-in Clerk branch is missing');
  assert.equal(
    signedIn.match(/<[a-z][a-zA-Z0-9-]*[\s/>]/),
    null,
    '#root must remain the direct grid owner with no signed-in DOM wrapper',
  );
});

test('bootstrap fails loudly and installs the required native Clerk bridges', () => {
  assert.match(bootstrapSource, /if \(!el\) throw new Error\('console: #root missing'\);/);
  assert.match(bootstrapSource, /installClerkDesktopBridge\(\);/);
  assert.match(bootstrapSource, /if \(import\.meta\.env\.VITE_CLERK_PUBLISHABLE_KEY\) \{\s+installClerkFapiTransport\(import\.meta\.env\.VITE_CLERK_PUBLISHABLE_KEY\);/);
  assert.match(bootstrapSource, /createRoot\(el\)\.render\(application\);/);
});

test('native auth changes reload the visible Console through the shared event subscription', () => {
  assert.match(reloadSource, /useCoreEvent\('auth:session-changed', \(\) => window\.location\.reload\(\)\)/);
  assert.match(reloadSource, /return null;/);
});
