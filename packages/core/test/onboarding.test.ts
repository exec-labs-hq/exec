import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextSetupStep } from '../src/onboarding/Setup.js';
import { listCatalogModels } from '../src/inference/hostedCompletionProvider.js';

test('onboarding goes directly from model preferences to voice preferences', () => {
  assert.equal(nextSetupStep('models'), 'voice');
  assert.equal(nextSetupStep('voice'), 'saving');
  assert.ok(listCatalogModels('anthropic').length > 0);
});
