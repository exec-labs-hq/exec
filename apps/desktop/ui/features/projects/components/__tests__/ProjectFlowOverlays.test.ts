import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(resolve(here, '../ProjectFlowOverlays.tsx'), 'utf8');

test('generic project progress stays hidden while an action dialog owns the flow', () => {
  expect(source).not.toContain('console/');
  expect(source).toContain('repositoryOperation && repositoryAction === null');
  expect(source).toContain("<OpenGitHubModal open={repositoryAction === 'github'} {...openGitHub} />");
  expect(source).toContain("<QuickStartModal open={repositoryAction === 'quick-start'} {...quickStart} />");
  expect(source).toContain('onCancel={() => onCancelOperation(repositoryOperation.id)}');
});

test('project deletion clears its target before invoking the asynchronous root action', () => {
  const deletion = readFileSync(resolve(here, '../ProjectDeletionDialog.tsx'), 'utf8');
  const action = deletion.slice(deletion.indexOf('const confirm ='));
  expect(action.indexOf('const repositoryId = repository.id;')).toBeGreaterThanOrEqual(0);
  expect(action.indexOf('onClose();')).toBeGreaterThan(action.indexOf('const repositoryId = repository.id;'));
  expect(action.indexOf('onDeleteRepository(repositoryId);')).toBeGreaterThan(action.indexOf('onClose();'));
  expect(source).toContain('repository.id === repositoryDeleteTargetId');
  expect(source).toContain('onClose={() => onDeleteTargetChange(null)}');
  expect(source).toContain('onDeleteRepository={onDeleteRepository}');
});

test('project and task failures keep their distinct recovery copy', () => {
  expect(source).toContain('Couldn’t complete that action');
  expect(source).toContain('Tasks could not be updated');
  expect(source).toContain('Adding Project…');
});

test('project failures support retry affordance through Try again action', () => {
  expect(source).toContain('onRetryRepositoryFlowError?: () => void;');
  expect(source).toContain('label="Try again"');
  expect(source).toContain('onClick={onRetryRepositoryFlowError}');
});
