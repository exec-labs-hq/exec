/**
 * Prompt manager tests.
 *
 * These assert the package-local prompt adapter keeps current behavior wired
 * through the root prompt workspace: brain prompts still inject skills,
 * narration prompts stay faithful/concise, approval wording is centralized,
 * and memory blocks remain bounded.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  COMPACTION_SYSTEM_PROMPT,
  LIVE_HOST_SYSTEM_PROMPT,
  NARRATION_SYSTEM_PROMPT,
  SPEECH_FORMATTER_SYSTEM_PROMPT,
  buildBackgroundWorkerTaskPrompt,
  buildBrainWorkerSystemPrompt,
  buildLiveHostDecisionPrompt,
  buildNarrationUserPrompt,
  buildPermissionPrompt,
  buildSpeechFormatPrompt,
  formatMemoryContextBlock,
} from '../src/prompts/index.js';
import { parseLiveHostDecision } from '../src/live/intent.js';

test('brain worker prompt injects cwd and skill catalog', () => {
  const prompt = buildBrainWorkerSystemPrompt({
    cwd: '/tmp/project',
    skills: [{ name: 'git-insights', description: 'Inspect local git history.' }],
  });

  assert.match(prompt, /You are Exec/);
  assert.match(prompt, /Runtime context:/);
  assert.match(prompt, /Working directory: \/tmp\/project/);
  assert.match(prompt, /Current date:/);
  assert.match(prompt, /OS:/);
  assert.match(prompt, /Available skills/);
  assert.match(prompt, /git-insights: Inspect local git history\./);
});

test('narration prompts are available through the central adapter', () => {
  assert.match(NARRATION_SYSTEM_PROMPT, /CONFIRMED events/);

  const user = buildNarrationUserPrompt('[confirmed ok] tests passed', ['checking tests'], 'terse');
  assert.match(user, /Verbosity: terse/);
  assert.match(user, /Already said this turn:\n- checking tests/);
  assert.match(user, /New confirmed events to narrate:\n\[confirmed ok\] tests passed/);
});

test('approval prompt wording is centralized', () => {
  assert.equal(
    buildPermissionPrompt({ toolName: 'bash', irreversible: true }),
    'bash: irreversible action - confirm?',
  );
  assert.equal(buildPermissionPrompt({ toolName: 'edit_file' }), 'edit_file: confirm?');
});

test('memory context block is bounded and formatted for prompt injection', () => {
  const block = formatMemoryContextBlock([
    { id: '1', kind: 'fact', text: 'User prefers short spoken updates.' },
    { id: '2', kind: 'trace', text: 'x'.repeat(1000) },
  ]);

  assert.match(block, /Relevant local memory/);
  assert.match(block, /\[fact\] User prefers short spoken updates\./);
  assert.ok(block.length <= 1700);
});

test('future live host and speech prompts are registered', () => {
  assert.match(LIVE_HOST_SYSTEM_PROMPT, /real-time conversation layer/);
  assert.match(SPEECH_FORMATTER_SYSTEM_PROMPT, /format text for TTS/i);
  assert.match(COMPACTION_SYSTEM_PROMPT, /Summarize earlier Exec conversation context/);
});

test('live host decision prompt injects state, utterance, and intent contract', () => {
  const prompt = buildLiveHostDecisionPrompt({
    utterance: 'actually only do Google auth',
    state: {
      mode: 'working',
      activeTaskId: 'task-1',
      activeTasks: [
        {
          id: 'task-1',
          title: 'Refactor auth flow',
          state: 'running',
          progress: 'reading auth bridge',
        },
      ],
    },
  });

  assert.match(prompt, /Allowed intents:\n- new_task/);
  assert.match(prompt, /"activeTaskId": "task-1"/);
  assert.match(prompt, /Latest user utterance:/);
  assert.match(prompt, /actually only do Google auth/);
  assert.match(prompt, /Return JSON only/);
});

test('live host decision parser normalizes model JSON safely', () => {
  const decision = parseLiveHostDecision({
    intent: 'modify_task',
    confidence: 2,
    taskId: ' task-1 ',
    spoken: 'Got it, narrowing to Google auth only.',
    workerInstruction: 'Only work on Google auth.',
    needsWorker: true,
  });

  assert.deepEqual(decision, {
    intent: 'modify_task',
    confidence: 1,
    taskId: 'task-1',
    spoken: 'Got it, narrowing to Google auth only.',
    workerInstruction: 'Only work on Google auth.',
    needsWorker: true,
  });

  assert.equal(parseLiveHostDecision({ intent: 'unknown', confidence: 0.4 }), null);
  assert.equal(parseLiveHostDecision({ intent: 'new_task', confidence: 'high' }), null);
});

test('background worker task prompt injects task and runtime context', () => {
  const prompt = buildBackgroundWorkerTaskPrompt({
    task: {
      id: 'task-9',
      title: 'Refactor auth flow',
      instruction: 'Only work on Google auth.',
      model: 'gpt-5.6-sol',
      sourceUtterance: 'actually only do Google auth',
    },
    context: {
      cwd: '/repo',
      approvalMode: 'assisted',
      activeTaskIds: ['task-9'],
      constraints: ['Do not touch React UI.'],
    },
  });

  assert.match(prompt, /background worker running a flagship model/);
  assert.match(prompt, /"id": "task-9"/);
  assert.match(prompt, /"model": "gpt-5\.6-sol"/);
  assert.match(prompt, /"approvalMode": "assisted"/);
  assert.match(prompt, /Do not touch React UI\./);
});

test('speech format prompt injects event and spoken word budget', () => {
  const prompt = buildSpeechFormatPrompt({
    purpose: 'progress',
    maxWords: 12,
    event: {
      taskId: 'task-9',
      state: 'running',
      phase: 'testing',
      summary: 'make test is running',
      verification: 'pending',
    },
  });

  assert.match(prompt, /Format this event for speech/);
  assert.match(prompt, /Speech purpose:\nprogress/);
  assert.match(prompt, /Keep it under 12 words/);
  assert.match(prompt, /"phase": "testing"/);
});
