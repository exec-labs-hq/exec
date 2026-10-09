import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

import { documentTurnPrompt } from '../prompt.js';

const here = dirname(fileURLToPath(import.meta.url));
const read = (path: string): string => readFileSync(resolve(here, path), 'utf8');
const contracts = read('../contracts.ts') + read('../state.ts');
const prompt = read('../prompt.ts');
const turnScope = read('../../runtime/document-turn-scope.ts');
const disk = read('../../runtime/disk.ts');
const stateHook = read('../../hooks/useDocumentAgentState.ts');
const recoveryHook = read('../../hooks/useDocumentAgentRecovery.ts');
const runHook = read('../../hooks/useDocumentAgentRun.ts');
const controllerHook = read('../../hooks/useDocumentAgent.ts');

test('the final model preserves the complete public Document Agent contract', () => {
  expect(contracts).toContain("export type DocumentAgentPhase = 'saving' | 'starting' | 'running' | 'waiting' | 'updating' | 'verifying' | 'settling' | 'blocked';");
  for (const contract of [
    'DocumentAgentRecovery',
    'DocumentAgentRun',
    'DocumentAgentState',
    'DocumentAgentStart',
    'DocumentAgentIO',
    'DocumentAgent',
  ]) expect(contracts).toContain(`export interface ${contract}`);
  expect(contracts).toContain('MarkdownWorkspaceTab, SavedMarkdownWorkspaceTab');
  expect(contracts).toContain('settleForThreads: (threadIds: ReadonlySet<string>) => Promise<boolean>;');
});

test('the final prompt preserves every document-turn instruction byte', () => {
  expect(documentTurnPrompt('/repo/notes.md', 'Add a title')).toBe([
    'You are editing one Markdown document for a person using the Exec editor.',
    'The document is /repo/notes.md.',
    'Read it, apply the request below, and write the complete updated document back to that exact path.',
    'Write it through a sibling temporary file and an atomic rename, so the document is never half-written.',
    'The person is watching the document while you work. When the request needs several sections, write the whole document again after each one rather than only at the end, so they see it fill in. Every write must be a complete, valid document.',
    'Preserve every byte the request does not ask you to change, including the file name.',
    'Do not create, delete, or modify any other file.',
    'Do not answer in prose. The updated document is your only deliverable.',
    '',
    'The request: Add a title',
  ].join('\n'));
});

test('the final runtime keeps typed native scope commands and safe disk guards', () => {
  expect(turnScope).toContain("from '../../../../../platform/tauri/harness/documents.js'");
  expect(turnScope).toContain('createDocumentHarnessSession(threadId, harnessId, modelId)');
  expect(turnScope).toContain('sendDocumentHarnessText(threadId, sessionId, text, effort)');
  expect(turnScope).toContain('closeDocumentHarnessSession(threadId, sessionId)');
  expect(disk.indexOf('const metadata = await getFileMetadata(path);')).toBeLessThan(
    disk.indexOf("if (metadata.mode !== 'editable') return null;"),
  );
  expect(disk).toContain('const file = await readWorkspaceFile(path);');
  expect(disk).toContain('errorMessage(error, fallback)');
});

test('the final controller keeps one state/ref owner and close-before-restore recovery', () => {
  expect(stateHook).toContain('const [state, setState] = useState<DocumentAgentState>(EMPTY_DOCUMENT_AGENT_STATE);');
  expect(stateHook).toContain('const handleRef = useRef<AgentTurnHandle | null>(null);');
  expect(stateHook).toContain('const pendingStartRef = useRef<PendingDocumentAgentStart | null>(null);');
  expect(stateHook).toContain('const targetRef = useRef<DocumentAgentTarget | null>(null);');
  expect(runHook.indexOf('await runtime.ioRef.current.flush(target.tabId);')).toBeLessThan(
    runHook.indexOf('const handle = await startAgentTurn('),
  );
  expect(runHook).toContain("phase: 'saving'");
  expect(recoveryHook.indexOf('await handle.stop();')).toBeLessThan(
    recoveryHook.indexOf('await restore(target, message, true,'),
  );
  expect(recoveryHook).toContain("kind: 'stop-failed'");
  expect(recoveryHook).toContain("kind: 'restore-failed'");
});

test('the final controller preserves bounded settlement', () => {
  expect(controllerHook).toContain("const SETTLE_TIMEOUT_MS = 20_000;");
  expect(controllerHook).toContain("if (current.phase === 'blocked') return false;");
  expect(controllerHook).toContain('await restoreMarkdownWorkspaceFile(target.threadId, target.path, target.baseline)');
  expect(controllerHook).toContain("from './useDocumentAgentState.js'");
  expect(controllerHook).toContain("from './useDocumentAgentRecovery.js'");
  expect(controllerHook).toContain("from './useDocumentAgentRun.js'");
});
