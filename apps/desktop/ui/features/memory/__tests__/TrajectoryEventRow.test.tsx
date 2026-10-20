import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TrajectoryEventRow } from '../components/TrajectoryEventRow.js';

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe('TrajectoryEventRow', () => {
  it('expands an activity row even when no safe payload was retained', async () => {
    await act(async () => {
      root.render(
        <TrajectoryEventRow
          event={{
            id: 'event-1',
            trajectory_id: 'trajectory-1',
            logical_key: 'event-1',
            sequence: 1,
            occurred_at: Date.now(),
            event_kind: 'tool_result',
            role: 'tool',
            tool_name: 'read_file',
            content_redacted: null,
            result_summary: null,
            outcome: 'ok',
            truncated: false,
            story_role: 'fix',
            story_role_source: 'code',
          }}
          isSelectMode={false}
          isSelected={false}
          onToggleSelect={() => undefined}
        />,
      );
    });

    const expand = host.querySelector('[role="button"]') as HTMLElement | null;
    expect(expand).toBeDefined();

    await act(async () => expand?.click());
    expect(host.textContent).toContain('No safe content was retained for this activity.');
    expect(host.textContent).toContain('Fix');
  });

  it('renders shruncified tool command preview and expands to formatted JSON', async () => {
    const jsonArgs = JSON.stringify({
      CommandLine: 'npm run test:ui',
      WaitMsBeforeAsync: 5000,
      toolSummary: 'Run UI tests',
    });

    await act(async () => {
      root.render(
        <TrajectoryEventRow
          event={{
            id: 'event-tool-1',
            trajectory_id: 'trajectory-1',
            logical_key: 'event-tool-1',
            sequence: 2,
            occurred_at: Date.now(),
            event_kind: 'tool_call',
            role: 'assistant',
            tool_name: 'bash',
            content_redacted: jsonArgs,
            result_summary: 'Ran UI test suite',
            outcome: 'success',
            truncated: false,
          }}
          isSelectMode={false}
          isSelected={false}
          onToggleSelect={() => undefined}
        />,
      );
    });

    // When collapsed, check badge, shruncified preview and outcome
    expect(host.textContent).toContain('bash');
    expect(host.textContent).toContain('$ npm run test:ui');
    expect(host.textContent).toContain('success');
    expect(host.textContent).not.toContain('Tool call arguments');

    // Click row to expand
    const row = host.querySelector('[role="button"]') as HTMLElement;
    expect(row).not.toBeNull();
    await act(async () => row.click());

    // When expanded, check the inspector card with formatted json
    expect(host.textContent).toContain('Tool call arguments');
    expect(host.textContent).toContain('"CommandLine": "npm run test:ui"');
    expect(host.textContent).toContain('"WaitMsBeforeAsync": 5000');
    expect(host.textContent).toContain('Copy');
  });

  it('renders shruncified user message preview and expands to full message', async () => {
    const fullMessage = 'In the memories page, we have memories, review, and trajectories.\nPlease make it look sleek and modern.';

    await act(async () => {
      root.render(
        <TrajectoryEventRow
          event={{
            id: 'event-user-1',
            trajectory_id: 'trajectory-1',
            logical_key: 'event-user-1',
            sequence: 3,
            occurred_at: Date.now(),
            event_kind: 'user_message',
            role: 'user',
            tool_name: null,
            content_redacted: fullMessage,
            result_summary: null,
            outcome: null,
            truncated: false,
          }}
          isSelectMode={false}
          isSelected={false}
          onToggleSelect={() => undefined}
        />,
      );
    });

    // Check collapsed preview: first line only
    expect(host.textContent).toContain('You');
    expect(host.textContent).toContain('In the memories page, we have memories, review, and trajectories.');
    expect(host.textContent).not.toContain('User prompt');

    // Expand
    const expandBtn = host.querySelector('[role="button"]') as HTMLElement | null;
    await act(async () => expandBtn?.click());

    // Check expanded content
    expect(host.textContent).toContain('User prompt');
    expect(host.textContent).toContain('Please make it look sleek and modern.');
  });

  it('uses sentence-case inspector headings and theme-adaptive surface tokens without uppercase or dark-only fills', async () => {
    await act(async () => {
      root.render(
        <TrajectoryEventRow
          event={{
            id: 'event-assistant-1',
            trajectory_id: 'trajectory-1',
            logical_key: 'event-assistant-1',
            sequence: 4,
            occurred_at: Date.now(),
            event_kind: 'assistant_message',
            role: 'assistant',
            tool_name: null,
            content_redacted: 'When a skill is created in Settings > Skills, it follows a two-step lifecycle.',
            result_summary: 'Explained skill lifecycle.',
            outcome: null,
            truncated: false,
          }}
          isSelectMode={false}
          isSelected={false}
          onToggleSelect={() => undefined}
          expanded
        />,
      );
    });

    expect(host.textContent).toContain('Assistant response');
    expect(host.textContent).not.toContain('Assistant Response');
    expect(host.textContent).toContain('Summary');

    const pre = host.querySelector('pre');
    expect(pre).not.toBeNull();
    expect(pre?.className).toContain('bg-sidebar');
    expect(pre?.className).not.toContain('bg-black');
    expect(host.querySelector('.uppercase')).toBeNull();
  });
});

describe('TrajectoryEventRow labels', () => {
  const base = {
    trajectory_id: 't', logical_key: 'k', sequence: 1, occurred_at: Date.now(), truncated: false,
    content_redacted: 'x', result_summary: null, outcome: null,
  };
  const labelOf = async (event: Record<string, unknown>) => {
    await act(async () => root.render(<TrajectoryEventRow event={{ ...base, id: 'e', ...event } as never} isSelectMode={false} isSelected={false} onToggleSelect={() => undefined} />));
    return host.textContent ?? '';
  };

  it('names the speaker and keeps the tool name as a chip next to a Tool call label', async () => {
    expect(await labelOf({ event_kind: 'system', role: 'system' })).toContain('Developer');
    expect(await labelOf({ event_kind: 'assistant', role: 'assistant' })).toContain('Assistant');
    const call = await labelOf({ event_kind: 'tool_use', role: 'assistant', tool_name: 'exec' });
    expect(call).toContain('Tool call');
    expect(host.querySelector('code')?.textContent).toBe('exec');
    expect(await labelOf({ event_kind: 'tool_result', role: 'toolResult', tool_name: 'exec' })).toContain('Tool result');
  });

  it('has no per-row Expand button', async () => {
    await labelOf({ event_kind: 'assistant', role: 'assistant' });
    expect(Array.from(host.querySelectorAll('button')).some((b) => b.textContent === 'Expand')).toBe(false);
  });
});
