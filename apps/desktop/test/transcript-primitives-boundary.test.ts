import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

function read(relativePath: string): string {
  return readFileSync(new URL(relativePath, import.meta.url), 'utf8');
}

test('final transcript primitives retain interaction guards', () => {
  const activity = read('../ui/features/conversations/transcript/components/ThreadActivityTrace.tsx');
  const elapsed = read('../ui/features/conversations/transcript/hooks/useActivityElapsed.ts');
  const assistant = read('../ui/features/conversations/transcript/components/ThreadAssistantMessage.tsx');
  const approval = read('../ui/features/conversations/transcript/components/ThreadApprovalRequest.tsx');
  const question = read('../ui/features/conversations/transcript/components/ThreadQuestionRequest.tsx');
  const code = read('../ui/features/conversations/transcript/components/ThreadCodeArtifact.tsx');
  const item = read('../ui/features/conversations/transcript/components/TranscriptItem.tsx');
  const viewport = read('../ui/features/conversations/transcript/components/TranscriptViewport.tsx');

  assert.match(elapsed, /window\.setInterval\([\s\S]*?1000\)/);
  assert.match(elapsed, /return \(\) => window\.clearInterval\(interval\)/);
  assert.match(activity, /aria-expanded=\{expanded\}/);
  assert.match(activity, /onClick=\{\(\) => setExpanded\(\(current\) => !current\)\}/);
  assert.match(assistant, /import \{ openExternalUrl \} from '.+window\.js';/);
  assert.match(assistant, /classifyWorkspaceLink\(href\)/);
  assert.match(assistant, /void openExternalUrl\(target\.href\);/);
  assert.match(assistant, /workspaceFileLinks\.openWorkspaceFile\(file\)/);
  assert.match(approval, /if \(!hasChoice \|\| submitting\) return;/);
  assert.match(approval, /finally \{[\s\S]*?setSubmitting\(false\);/);
  assert.match(approval, /role=\{choiceMode === 'single' \? 'radio' : 'checkbox'\}/);
  assert.match(question, /const value = answer\.trim\(\) \|\| selected;/);
  assert.match(question, /if \(!value \|\| submitting\) return;/);
  assert.match(question, /onClick=\{\(\) => \{ setSelected\(choice\); setAnswer\(''\); \}\}/);
  assert.match(code, /await navigator\.clipboard\.writeText\(code\);/);
  assert.match(code, /window\.setTimeout\(\(\) => setCopied\(false\), 1500\)/);
  assert.doesNotMatch(item, /console\/turnlog\/ThreadPrimitives/);
  assert.doesNotMatch(viewport, /console\/turnlog\/ThreadPrimitives/);
});
