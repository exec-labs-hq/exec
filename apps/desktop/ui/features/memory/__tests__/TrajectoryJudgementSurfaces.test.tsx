import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { JudgementSummary } from '../components/JudgementSummary.js';
import { StoryRoleTag } from '../components/StoryRoleTag.js';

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

describe('trajectory judgement surfaces', () => {
  it('renders score bands and the safe gate explanation', async () => {
    await act(async () => {
      root.render(<JudgementSummary judgedAt={1_710_000_000} judgement={{ gate_reason: { kind: 'task_not_succeeded' }, reusable: 0.1, evidence: 0.8 }} />);
    });

    expect(host.textContent).toContain('Judged');
    expect(host.textContent).toContain('Reusable');
    expect(host.textContent).toContain('Low');
    expect(host.textContent).toContain('High');
    expect(host.textContent).toContain("The task didn't finish.");
  });

  it('labels only recognized story roles', async () => {
    await act(async () => root.render(<StoryRoleTag role="user_correction" />));
    expect(host.textContent).toContain('You corrected');
  });
});
