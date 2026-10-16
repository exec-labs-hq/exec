import assert from 'node:assert/strict';
import { test } from 'vitest';
import {
  deserializeArtifactTab,
  findArtifactTab,
  newArtifactTab,
  openArtifactTab,
  updateArtifactTab,
} from '../artifact-tabs.js';
import { deserializeWorkspaceTabs } from '../deserialization-v1.js';
import { serializeWorkspaceTabs } from '../serialization-v1.js';
import { emptyWorkspaceTabs } from '../state.js';
import type { ArtifactWorkspaceTab } from '../types.js';

function sampleArtifact(overrides: Partial<ArtifactWorkspaceTab> = {}): ArtifactWorkspaceTab {
  return {
    ...newArtifactTab({
      artifactId: 'art_11111111-2222-3333-4444-555555555555',
      slug: 'sprint-metrics',
      threadId: 'thread-1',
      title: 'Sprint Metrics',
      versionId: 'v1',
    }),
    ...overrides,
  };
}

test('openArtifactTab deduplicates by threadId and artifactId', () => {
  const first = sampleArtifact();
  const opened = openArtifactTab(emptyWorkspaceTabs(), first);
  assert.equal(opened.tabs.length, 1);
  assert.equal(opened.activeId, first.id);

  const duplicate = sampleArtifact({ title: 'Updated Sprint Metrics' });
  const reopened = openArtifactTab(opened, duplicate);
  assert.equal(reopened.tabs.length, 1);
  assert.equal(reopened.activeId, first.id);
});

test('a draft and a saved artifact sharing a folder name stay separate tabs', () => {
  const saved = sampleArtifact();
  const draft = sampleArtifact({ artifactId: 'art_99999999-2222-3333-4444-555555555555', draft: true });
  const state = openArtifactTab(openArtifactTab(emptyWorkspaceTabs(), saved), draft);
  assert.equal(state.tabs.length, 2);
  assert.equal(findArtifactTab(state, 'thread-1', draft.artifactId)?.id, draft.id);
  assert.equal(findArtifactTab(state, 'thread-2', draft.artifactId), undefined);
});

test('updateArtifactTab updates title, versionId, slug, and clears draft when saved', () => {
  const draft = sampleArtifact({ draft: true, versionId: null });
  const initial = openArtifactTab(emptyWorkspaceTabs(), draft);
  const updated = updateArtifactTab(initial, draft.id, {
    title: 'Release Dashboard',
    slug: 'release-dashboard',
    versionId: 'v2',
    draft: false,
  });
  const tab = updated.tabs[0] as ArtifactWorkspaceTab;
  assert.equal(tab.title, 'Release Dashboard');
  assert.equal(tab.slug, 'release-dashboard');
  assert.equal(tab.versionId, 'v2');
  assert.equal(tab.draft, undefined);
});

test('serializeWorkspaceTabs and deserializeWorkspaceTabs round-trip artifact tabs', () => {
  const saved = sampleArtifact({ pinned: true, unpinnedIndex: 0 });
  const draft = sampleArtifact({
    artifactId: 'art_22222222-3333-4444-5555-666666666666',
    slug: 'untitled-artifact',
    title: 'Untitled artifact',
    versionId: null,
    draft: true,
  });
  const state = openArtifactTab(openArtifactTab(emptyWorkspaceTabs(), saved), draft);
  const raw = serializeWorkspaceTabs(state);
  const restored = deserializeWorkspaceTabs(raw)!;

  assert.equal(restored.tabs.length, 2);
  assert.deepEqual(restored.tabs[0], saved);
  assert.deepEqual(restored.tabs[1], draft);
  assert.equal(deserializeArtifactTab({ kind: 'artifact', id: '', title: 'Bad' }), null);
});
