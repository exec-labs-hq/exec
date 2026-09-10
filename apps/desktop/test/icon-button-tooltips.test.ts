import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path: string): string =>
  readFileSync(new URL(`../ui/${path}`, import.meta.url), 'utf8');

const sources: Record<string, string> = {
  main: read('console/main.tsx'),
  harnessComposer: read('console/HarnessComposer.tsx'),
  composer: read('shared/cluster/Composer.tsx'),
  voiceCluster: read('shared/cluster/VoiceCluster.tsx'),
  rightPanel: read('console/RightPanel.tsx'),
  sidebar: read('console/Sidebar.tsx'),
  workspaceTabs: read('console/WorkspaceTabs.tsx'),
  attachmentChips: read('console/PromptAttachmentChips.tsx'),
};

test('every touched surface imports the Astryx Tooltip', () => {
  for (const [name, source] of Object.entries(sources)) {
    assert.match(
      source,
      /from '@astryxdesign\/core\/Tooltip'/,
      `${name} must import the Astryx Tooltip`,
    );
  }
});

test('icon-only buttons use the Astryx Tooltip without a hover indication', () => {
  const expectations: Array<[keyof typeof sources, string]> = [    ['main', '<Tooltip content="Toggle files panel" hasHoverIndication={false}>'],
    ['main', '<Tooltip content="Usage across projects" hasHoverIndication={false}>'],
    ['main', '<Tooltip content="Back" hasHoverIndication={false}>'],
    ['main', '<Tooltip content="Forward" hasHoverIndication={false}>'],
    ['harnessComposer', '<Tooltip content="Switch to voice" hasHoverIndication={false}>'],
    ['harnessComposer', '<Tooltip content="Remove attached findings" hasHoverIndication={false}>'],
    ['composer', '<Tooltip content="Switch to voice" hasHoverIndication={false}>'],
    ['composer', '<Tooltip content="Send" hasHoverIndication={false}>'],
    ['voiceCluster', "<Tooltip content={muted ? 'Unmute microphone' : 'Mute microphone'} hasHoverIndication={false}>"],
    ['rightPanel', '<Tooltip content="Refresh working tree" hasHoverIndication={false}>'],
    ['rightPanel', '<Tooltip content="Toggle search details" hasHoverIndication={false}>'],
    ['sidebar', '<Tooltip content="New task" hasHoverIndication={false}>'],
    ['sidebar', '<Tooltip content="Add Project" hasHoverIndication={false}>'],
    ['sidebar', '<Tooltip content="Archive" hasHoverIndication={false}>'],
    ['sidebar', '<Tooltip content="Delete" hasHoverIndication={false}>'],
    ['sidebar', '<Tooltip content="New workspace" hasHoverIndication={false}>'],
    ['workspaceTabs', '<Tooltip content="New workspace tab" hasHoverIndication={false}>'],
    ['workspaceTabs', '<Tooltip content="Close tab" hasHoverIndication={false}>'],
    ['harnessComposer', '<Tooltip content="Remove attachment" hasHoverIndication={false}>'],
    ['attachmentChips', '<Tooltip content="Remove attachment" hasHoverIndication={false}>'],
  ];
  for (const [name, snippet] of expectations) {
    const source: string = sources[name] ?? '';
    assert.ok(
      source.includes(snippet),
      `${name} must render ${snippet}`,
    );
  }
});

test('tooltips stay short: no label runs past four words', () => {
  // Static tooltip copy is at most four words. Dynamic content is either a
  // short static label or a bounded count phrase, never a name or path.
  const longStatic: Array<[keyof typeof sources, string]> = [
    ['harnessComposer', 'content={`Remove'],
    ['attachmentChips', 'content={`Remove'],
    ['sidebar', 'content={`Archive'],
    ['sidebar', 'content={`Delete'],
    ['sidebar', 'content={`New workspace in'],
    ['workspaceTabs', 'content={`Close'],
  ];
  for (const [name, snippet] of longStatic) {
    const source: string = sources[name] ?? '';
    assert.ok(
      !source.includes(snippet),
      `${name} must not embed names or paths in tooltip content`,
    );
  }
});

test('icon-only buttons no longer carry native title tooltips', () => {
  const forbidden: Array<[keyof typeof sources, string]> = [
    ['main', 'title="Usage across projects"'],
    ['harnessComposer', 'title="Voice mode"'],
    ['composer', 'title="Voice mode"'],
    ['voiceCluster', "title={muted ? 'Unmute mic' : 'Mute mic'}"],
    ['voiceCluster', "title={workspaceLabel}"],
    ['rightPanel', 'title="Refresh working tree"'],
    ['sidebar', 'title="New task"'],
  ];
  for (const [name, snippet] of forbidden) {
    const source: string = sources[name] ?? '';
    assert.ok(
      !source.includes(snippet),
      `${name} must not keep native ${snippet}`,
    );
  }
});

test('text-labeled controls keep their overflow title fallbacks', () => {
  // These buttons show visible text, so they are not icon-only: the native
  // title remains as a truncation fallback rather than becoming a Tooltip.
  assert.ok((sources['harnessComposer'] ?? '').includes("title={selectedRepository?.name ?? 'Choose Project'}"));
  assert.ok((sources['rightPanel'] ?? '').includes('title={folder}'));
});
