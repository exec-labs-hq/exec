import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('Project deletion uses the shared destructive dialog', () => {
  const shell = readFileSync(new URL('../ui/app/console/composition/ConsoleShellRegion.tsx', import.meta.url), 'utf8');
  const overlays = readFileSync(new URL('../ui/features/projects/components/ProjectFlowOverlays.tsx', import.meta.url), 'utf8');
  const actions = readFileSync(new URL('../ui/features/projects/hooks/useDestructiveWorkspaceActions.ts', import.meta.url), 'utf8');

  assert.doesNotMatch(shell, /window\.confirm\(`Delete/);
  assert.match(shell, /<ProjectFlowOverlays[\s\S]*?repositoryDeleteTargetId=\{root\.repositoryDeleteTargetId\}[\s\S]*?onDeleteTargetChange=\{root\.setRepositoryDeleteTargetId\}[\s\S]*?onDeleteRepository=\{\(repositoryId\) => void document\.deleteProject\(repositoryId\)\}/);
  assert.match(overlays, /title="Delete this Project\?"/);
  assert.match(overlays, /actionLabel="Delete Project"/);
  assert.match(overlays, /actionVariant="destructive"/);
  assert.match(overlays, /const repositoryId = repositoryDeleteTargetId;\s*onDeleteTargetChange\(null\);\s*if \(repositoryId\) onDeleteRepository\(repositoryId\);/);
  assert.match(actions, /await deleteRepository\(repositoryId\);/);
  assert.match(actions, /for \(const conversationId of sessionIds\) void voice\.unbindConversation\(conversationId\);[\s\S]*?void voice\.release\(\);/);
});
