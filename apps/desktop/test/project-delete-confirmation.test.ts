import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('Project deletion uses the shared destructive dialog', () => {
  const shell = readFileSync(new URL('../ui/app/console/composition/ConsoleShellRegion.tsx', import.meta.url), 'utf8');
  const overlays = readFileSync(new URL('../ui/features/projects/components/ProjectFlowOverlays.tsx', import.meta.url), 'utf8');
  const deletion = readFileSync(new URL('../ui/features/projects/components/ProjectDeletionDialog.tsx', import.meta.url), 'utf8');
  const actions = readFileSync(new URL('../ui/features/projects/hooks/useDestructiveWorkspaceActions.ts', import.meta.url), 'utf8');

  assert.doesNotMatch(shell, /window\.confirm\(`Delete/);
  assert.match(shell, /<ProjectFlowOverlays[\s\S]*?repositoryDeleteTargetId=\{root\.repositoryDeleteTargetId\}[\s\S]*?onDeleteTargetChange=\{root\.setRepositoryDeleteTargetId\}[\s\S]*?onDeleteRepository=\{\(repositoryId\) => void document\.deleteProject\(repositoryId\)\}/);
  assert.match(overlays, /<ProjectDeletionDialog[\s\S]*?repository\.id === repositoryDeleteTargetId/);
  assert.match(overlays, /onClose=\{\(\) => onDeleteTargetChange\(null\)\}/);
  assert.match(overlays, /onDeleteRepository=\{onDeleteRepository\}/);
  assert.match(deletion, /from '@astryxdesign\/core\/Dialog'/);
  assert.match(deletion, /Delete project "\$\{repository\.name\}"\?/);
  assert.match(deletion, /role="alertdialog"[\s\S]*?aria-labelledby=\{titleId\}[\s\S]*?aria-describedby=\{descriptionId\}/);
  assert.match(deletion, /label="Cancel"[\s\S]*?data-autofocus/);
  assert.match(deletion, /variant="ghost" className="text-destructive hover:bg-destructive\/10"[\s\S]*?label="Delete project"/);
  assert.match(deletion, /isDisabled=\{loopsStatus !== 'ready'\}/);
  assert.match(deletion, /const repositoryId = repository\.id;\s*onClose\(\);\s*onDeleteRepository\(repositoryId\);/);
  assert.match(actions, /await deleteRepository\(repositoryId\);/);
  assert.match(actions, /for \(const conversationId of sessionIds\) void voice\.unbindConversation\(conversationId\);[\s\S]*?void voice\.release\(\);/);
});
