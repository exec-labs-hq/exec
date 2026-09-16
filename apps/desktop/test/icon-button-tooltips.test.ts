import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path: string): string =>
  readFileSync(new URL(`../ui/${path}`, import.meta.url), 'utf8');

const sources: Record<string, string> = {
  titleBar: read('app/console/shell/ConsoleTitleBar.tsx'),
  composerInput: read('features/conversations/composer/components/ComposerInput.tsx'),
  composer: read('features/conversations/composer/Composer.tsx'),
  voiceCluster: read('features/voice/components/VoiceCluster.tsx'),
  workspaceRailDestinations: read('features/workspace/rail/WorkspaceRailDestinations.tsx'),
  workspaceChangesList: read('features/workspace/changes/components/WorkspaceChangesFileList.tsx'),
  workspaceFileSearchControls: read('features/workspace/files/components/WorkspaceFileSearchControls.tsx'),
  sidebarRepositoryPanel: read('features/navigation/sidebar/SidebarRepositoryPanel.tsx'),
  sidebarRepositoryGroup: read('features/navigation/sidebar/SidebarRepositoryGroup.tsx'),
  sidebarTasksPanel: read('features/navigation/sidebar/SidebarTasksPanel.tsx'),
  sidebarThreadLeaf: read('features/navigation/sidebar/SidebarThreadLeaf.tsx'),
  workspaceTabs: [
    read('features/workspace/tabs/WorkspaceTabStripList.tsx'),
    read('features/workspace/tabs/WorkspaceTabStripMenus.tsx'),
  ].join('\n'),
  attachmentChips: read('features/conversations/composer/attachments/components/PromptAttachmentChips.tsx'),
  composerContextChips: read('features/conversations/composer/components/ComposerContextChips.tsx'),
};
const composerRepositoryPicker = read('features/conversations/composer/components/ComposerRepositoryPicker.tsx');
const workspaceChangesGroup = read('features/workspace/changes/components/WorkspaceChangesFileGroup.tsx');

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
  const expectations: Array<[keyof typeof sources, string]> = [    ['titleBar', '<Tooltip content="Toggle files panel" hasHoverIndication={false}>'],
    ['titleBar', '<Tooltip content="Usage across projects" hasHoverIndication={false}>'],
    ['titleBar', '<Tooltip content="Back" hasHoverIndication={false}>'],
    ['titleBar', '<Tooltip content="Forward" hasHoverIndication={false}>'],
    ['composerInput', '<Tooltip content="Switch to voice" hasHoverIndication={false}>'],
    ['composerContextChips', '<Tooltip content="Remove attached findings" hasHoverIndication={false}>'],
    ['composer', '<Tooltip content="Switch to voice" hasHoverIndication={false}>'],
    ['composer', '<Tooltip content="Send" hasHoverIndication={false}>'],
    ['voiceCluster', "<Tooltip content={muted ? 'Unmute microphone' : 'Mute microphone'} hasHoverIndication={false}>"],
    ['workspaceChangesList', '<Tooltip content="Refresh working tree" hasHoverIndication={false}>'],
    ['workspaceFileSearchControls', '<Tooltip content="Toggle search details" hasHoverIndication={false}>'],
    ['sidebarTasksPanel', '<Tooltip content="New task" hasHoverIndication={false}>'],
    ['sidebarRepositoryPanel', '<Tooltip content="Add Project" hasHoverIndication={false}>'],
    ['sidebarThreadLeaf', '<Tooltip content="Archive" hasHoverIndication={false}>'],
    ['sidebarTasksPanel', '<Tooltip content="Archive" hasHoverIndication={false}>'],
    ['sidebarRepositoryGroup', '<Tooltip content="Delete" hasHoverIndication={false}>'],
    ['sidebarRepositoryGroup', '<Tooltip content="New workspace" hasHoverIndication={false}>'],
    ['workspaceTabs', '<Tooltip content="New workspace tab" hasHoverIndication={false}>'],
    ['workspaceTabs', '<Tooltip content="Close tab" hasHoverIndication={false}>'],
    ['composerContextChips', '<Tooltip content="Remove attachment" hasHoverIndication={false}>'],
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
    ['attachmentChips', 'content={`Remove'],
    ['sidebarThreadLeaf', 'content={`Archive'],
    ['sidebarRepositoryGroup', 'content={`Delete'],
    ['sidebarRepositoryGroup', 'content={`New workspace in'],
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
    ['titleBar', 'title="Usage across projects"'],
    ['composerInput', 'title="Voice mode"'],
    ['composer', 'title="Voice mode"'],
    ['voiceCluster', "title={muted ? 'Unmute mic' : 'Mute mic'}"],
    ['voiceCluster', "title={workspaceLabel}"],
    ['workspaceChangesList', 'title="Refresh working tree"'],
    ['sidebarTasksPanel', 'title="New task"'],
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
  assert.ok(composerRepositoryPicker.includes("title={selectedRepository?.name ?? 'Choose Project'}"));
  assert.ok(workspaceChangesGroup.includes('title={folder}'));
});
