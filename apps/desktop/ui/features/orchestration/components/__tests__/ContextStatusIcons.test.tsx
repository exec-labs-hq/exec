import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { RunView, WorkerLiveness, WorkerView } from '../../model/contracts.js';
import { orchestrationTreeContext } from '../../model/tree.js';
import { AgentLogos } from '../AgentLogos.js';
import { ContextStatusIcons, contextStatusLabel } from '../ContextStatusIcons.js';

const worker = (id: string, harnessId: string, liveness: WorkerLiveness): WorkerView => ({
  id, harnessId, liveness, parentWorkerId: 'root', role: 'worker', headline: null, roleId: 'reviewer',
  roleName: 'Reviewer', planner: false, title: id, mutationCapability: 'read_only', generation: 1,
  interfaceMode: 'managed', modelId: null, conversationId: id, lastActivity: null, latestReport: null,
  lastEventAtMs: 0, startedAtMs: null, endedAtMs: null, mayHaveMutated: false, failureCode: null, holdsWriteLease: false,
});
function context(workers: WorkerView[]) {
  const run: RunView = { runId: 'run-1', threadId: 'thread-1', parentConversationId: 'parent', parentTitle: 'Parent',
    createdAtMs: 0, planDecision: null, workers: [
      { ...worker('root', 'opencode', 'working'), parentWorkerId: null, role: 'orchestrator', conversationId: 'parent' }, ...workers,
    ] };
  return orchestrationTreeContext(run, 'parent')!;
}
const markup = (node: React.ReactNode): HTMLDivElement => {
  const host = document.createElement('div'); host.innerHTML = renderToStaticMarkup(node); return host;
};

describe('bounded orchestration icons', () => {
  it('shows one working icon and the true count for five agents of the same kind', () => {
    const workers = Array.from({ length: 5 }, (_, i) => worker(`w${i}`, 'opencode', 'working'));
    const host = markup(<ContextStatusIcons context={context(workers)} />);
    expect(host.querySelectorAll('svg')).toHaveLength(1);
    expect(host.textContent).toBe('5');
    expect(contextStatusLabel(context(workers))).toBe('5 working');
  });

  it('shows at most three distinct agent logos and describes the hidden kinds', () => {
    const workers = ['opencode', 'pi', 'claude_code', 'kimi_code', 'command_code'].map((id) => worker(id, id, 'working'));
    const host = markup(<AgentLogos workers={workers} />);
    expect(host.querySelectorAll('img')).toHaveLength(3);
    expect(host.textContent).toContain('+2');
    expect(host.querySelector('[title="2 more agent types"]')).not.toBeNull();
  });

  it('fuses mixed states into one pill led by the state that needs attention', () => {
    const states: WorkerLiveness[] = ['working', 'failed', 'needs_parent', 'ready', 'queued'];
    const value = context(states.map((state, i) => worker(`w${i}`, 'opencode', state)));
    const host = markup(<ContextStatusIcons context={value} />);
    expect(host.querySelectorAll('svg')).toHaveLength(1);
    expect(host.textContent).toBe('1/5');
    expect(host.querySelector('[aria-label]')?.getAttribute('aria-label')).toContain('1 failed');
    expect(contextStatusLabel(value)).toContain('1 done');
    expect(contextStatusLabel(value)).toContain('1 queued');
  });
});
