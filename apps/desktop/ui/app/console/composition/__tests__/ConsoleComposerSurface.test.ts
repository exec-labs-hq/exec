import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const read = (path: string): string => readFileSync(resolve(here, path), 'utf8');
const source = read('../ConsoleComposerSurface.tsx');
const composerRegion = read('../ConsoleComposerRegion.tsx');

test('the composition adapter preserves task, document, voice, Goal, and conversation precedence', () => {
  expect(source).toContain('taskOrNoThread={hasTaskConversation || !hasActiveThread}');
  expect(source).toContain('hasDocument={document !== null}');
  expect(source).toContain('suppressConversation={isGoalActive}');
  expect(source).toContain('<TaskComposer');
  expect(source).toContain('scopeId={task.scopeId}');
  expect(source).toContain('reuseActiveConversation={hasTaskConversation}');
  expect(source).toContain('<MarkdownDocumentComposer key={document.id} {...document.props} />');
  expect(source).toContain('<VoiceCluster {...voice} />');
  expect(source).toContain('<HarnessComposer {...conversation} />');
});

test('the Console region supplies explicit composition data instead of retaining mode render closures', () => {
  expect(composerRegion).toContain("from './ConsoleComposerSurface.js'");
  expect(composerRegion).toContain('<ConsoleComposerSurface');
  expect(composerRegion).toContain('document={promptDocument ? {');
  expect(composerRegion).toContain('voice={{');
  expect(composerRegion).toContain('conversation={{');
  expect(composerRegion).not.toContain('renderDocumentSurface={()');
  expect(composerRegion).not.toContain('renderVoiceSurface={()');
  expect(composerRegion).not.toContain('renderConversationSurface={()');
});
