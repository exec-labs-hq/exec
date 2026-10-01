import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  availableWorkerAgents,
  createFallbackCandidate,
  isTerminalWorkerCandidate,
  removeCandidateSafely,
  reorderCandidates,
  workerAgentName,
} from '../model.js';

describe('availableWorkerAgents', () => {
  it('offers all enabled managed and terminal agents and excludes disabled ones', () => {
    const agents = availableWorkerAgents(
      [
        { harnessId: 'codex', displayName: 'Codex Custom', enabled: true, readiness: 'ready' },
        { harnessId: 'claude_code', displayName: 'Claude Code', enabled: false, readiness: 'ready' },
        { harnessId: 'pi', displayName: 'Pi', enabled: true, readiness: 'needs_setup' },
        { harnessId: 'opencode', displayName: 'OpenCode', enabled: true, readiness: 'ready' },
      ] as never,
      [
        { id: 'terminal:curated:copilot', displayName: 'Copilot', enabled: true, acceptsLaunchPrompt: false },
        { id: 'terminal:curated:antigravity', displayName: 'Antigravity', enabled: true, acceptsLaunchPrompt: true },
        { id: 'terminal:curated:prime_agent', displayName: 'Prime Agent', enabled: false, acceptsLaunchPrompt: false },
      ] as never,
    );

    const managedIds = agents.filter((a) => a.interfaceMode === 'managed').map((a) => a.harnessId);
    expect(managedIds).toEqual(['codex', 'pi', 'opencode']);
    expect(managedIds).not.toContain('claude_code');

    const terminalIds = agents.filter((a) => a.interfaceMode === 'terminal').map((a) => a.harnessId);
    expect(terminalIds).toEqual(['terminal:curated:copilot', 'terminal:curated:antigravity']);
    expect(terminalIds).not.toContain('terminal:curated:prime_agent');
  });

  it('returns empty list when inventory and terminal agents are provided but none are enabled', () => {
    const agents = availableWorkerAgents([], []);
    expect(agents).toEqual([]);
  });

  it('returns all certified managed harnesses when inventory is undefined (unit test fallback)', () => {
    const agents = availableWorkerAgents(undefined, []);
    const managedIds = agents.filter((a) => a.interfaceMode === 'managed').map((a) => a.harnessId);
    expect(managedIds).toEqual(['opencode', 'codex', 'claude_code', 'pi']);
  });
});


it('never shows a curated terminal identifier as the worker-facing name', () => {
  expect(workerAgentName('terminal:curated:antigravity', [])).toBe('Antigravity');
});

it('recognizes a terminal route from its durable identity even if a legacy record has the wrong mode', () => {
  expect(isTerminalWorkerCandidate({ interfaceMode: 'managed', harnessId: 'terminal:curated:antigravity' })).toBe(true);
});

describe('reorderCandidates', () => {
  it('moves the fallback to primary and renumbers the persisted route', () => {
    const candidates = [
      { harnessId: 'codex', position: 0 },
      { harnessId: 'claude_code', position: 1 },
    ];

    expect(reorderCandidates(candidates, 1, 0)).toEqual([
      { harnessId: 'claude_code', position: 0 },
      { harnessId: 'codex', position: 1 },
    ]);
  });

  it('leaves an out-of-range move unchanged', () => {
    const candidates = [{ harnessId: 'codex', position: 0 }];

    expect(reorderCandidates(candidates, 0, 1)).toEqual(candidates);
  });
});

describe('removeCandidateSafely', () => {
  it('strictly prevents removing the only candidate when candidates.length <= 1', () => {
    const single = [{ harnessId: 'opencode', position: 0 }];
    expect(removeCandidateSafely(single, 0)).toEqual(single);
  });

  it('removes candidate and renumbers remaining candidates when length > 1', () => {
    const two = [
      { harnessId: 'opencode', position: 0 },
      { harnessId: 'codex', position: 1 },
    ];
    expect(removeCandidateSafely(two, 0)).toEqual([{ harnessId: 'codex', position: 0 }]);
  });
});

describe('createFallbackCandidate', () => {
  it('picks an alternative certified agent from the available list to avoid duplicate error', () => {
    const primary = {
      interfaceMode: 'managed' as const,
      harnessId: 'opencode',
      modelId: null,
      modelEffort: null,
      position: 0,
    };
    const agents = availableWorkerAgents();
    const fallback = createFallbackCandidate(primary, agents, 1);

    expect(fallback.position).toBe(1);
    expect(fallback.harnessId).not.toBe('opencode');
    expect(fallback.interfaceMode).toBe('managed');
  });
});


it('edits the coding-agent route for built-in worker roles instead of rendering it read-only', () => {
  const roleRow = readFileSync(resolve(import.meta.dirname, '../RoleRow.tsx'), 'utf8');

  expect(roleRow).not.toContain('role.builtIn ? (\n        <RoleView');
});

it('keeps a compact left agent picker and a right model plus effort control', () => {
  const candidateList = readFileSync(resolve(import.meta.dirname, '../CandidateList.tsx'), 'utf8');
  const roleEditors = [
    readFileSync(resolve(import.meta.dirname, '../RoleEditor.tsx'), 'utf8'),
    readFileSync(resolve(import.meta.dirname, '../BuiltinRoleRouteEditor.tsx'), 'utf8'),
  ].join('\n');

  expect(candidateList).not.toContain('Coding agents, in order');
  expect(candidateList).not.toContain('Primary + one fallback');
  expect(candidateList).not.toContain('Drag the grip to reorder');
  expect(candidateList).toContain('ModelSelect');
  expect(candidateList).toContain('w-40 shrink-0');
  expect(candidateList).toContain('border border-border bg-card');
  expect(candidateList).toContain("terminalCandidate ? 'w-36' : 'w-52'");
  expect(candidateList).toContain('appearance-none');
  expect(candidateList).toContain('ChevronDownGlyph');
  expect(candidateList).toContain('truncate bg-transparent pr-4');
  expect(candidateList).toContain('Add fallback');
  expect(candidateList).toContain('terminalOnly={terminalCandidate}');
  const modelSelect = readFileSync(resolve(import.meta.dirname, '../ModelSelect.tsx'), 'utf8');
  expect(modelSelect).toContain('ModelEffortSelector');
  expect(modelSelect).toContain('useRememberedHarnessModels');
  expect(modelSelect).toContain('appearance-none');
  expect(roleEditors).toContain('modelId: candidate.modelId');
  expect(roleEditors).toContain('modelEffort: candidate.modelEffort');
  expect(candidateList).toContain('disabled={candidates.length <= 1}');
});

