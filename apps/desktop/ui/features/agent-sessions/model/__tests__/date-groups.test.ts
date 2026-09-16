import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { AgentSessionSummary } from '../../../../entities/agent-session/model/contracts.js';
import {
  agentSessionDateGroupId,
  groupAgentSessionsByDate,
  isAgentSessionDateGroupCollapsedByDefault,
} from '../date-groups.js';

function session(id: string, updatedAt: number): AgentSessionSummary {
  return {
    id,
    origin: 'exec',
    experience: 'managed',
    agentId: 'codex',
    title: id,
    updatedAt,
    resume: 'available',
    resumeReason: null,
    workingCopyLabel: null,
    canContinue: false,
    stale: false,
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 8, 7, 12));
});

afterEach(() => vi.useRealTimers());

test('keeps newest-first rows grouped in arrival order and only opens recent groups', () => {
  const now = Date.now() / 1000;
  const grouped = groupAgentSessionsByDate([
    session('newest', now),
    session('same-day', now - 60),
    session('older', now - 86_400 * 10),
  ]);

  expect(grouped[0]?.rows.map((row) => row.id)).toEqual(['newest', 'same-day']);
  expect(grouped[1]?.rows.map((row) => row.id)).toEqual(['older']);
  expect(isAgentSessionDateGroupCollapsedByDefault({ label: 'Today', recent: true, rows: [] })).toBe(false);
  expect(isAgentSessionDateGroupCollapsedByDefault({ label: 'Yesterday', recent: false, rows: [] })).toBe(true);
});

test('keeps date-label DOM ids stable', () => {
  expect(agentSessionDateGroupId('Earlier this week')).toBe('agent-sessions-earlier-this-week');
  expect(agentSessionDateGroupId('Before that!')).toBe('agent-sessions-before-that-');
});
