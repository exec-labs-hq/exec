import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { CandidateList } from '../CandidateList.js';
import { availableWorkerAgents } from '../model.js';

describe('CandidateList component', () => {
  const defaultAgents = availableWorkerAgents();

  it('disables the remove button when only a single candidate is present', () => {
    const html = renderToStaticMarkup(
      createElement(CandidateList, {
        candidates: [
          {
            harnessId: 'opencode',
            interfaceMode: 'managed',
            modelId: null,
            modelEffort: null,
            position: 0,
          },
        ],
        agents: defaultAgents,
        onAdd: () => {},
        onMove: () => {},
        onRemove: () => {},
        onPatch: () => {},
      }),
    );

    // Primary agent is recognized cleanly without false (unavailable)
    expect(html).toContain('OpenCode');
    expect(html).not.toContain('OpenCode (unavailable)');

    // The single agent cannot be removed
    expect(html).toContain('aria-label="Remove agent 1"');
    expect(html).toContain('aria-label="Remove agent 1" disabled=""');

    // "Add fallback" is visible and not disabled
    expect(html).toContain('Add fallback');
    expect(html).not.toContain('label="Add fallback" disabled=""');
  });

  it('enables the remove button when multiple candidates exist', () => {
    const html = renderToStaticMarkup(
      createElement(CandidateList, {
        candidates: [
          {
            harnessId: 'opencode',
            interfaceMode: 'managed',
            modelId: null,
            modelEffort: null,
            position: 0,
          },
          {
            harnessId: 'codex',
            interfaceMode: 'managed',
            modelId: null,
            modelEffort: null,
            position: 1,
          },
        ],
        agents: defaultAgents,
        onAdd: () => {},
        onMove: () => {},
        onRemove: () => {},
        onPatch: () => {},
      }),
    );

    // Both candidates can be removed (neither has disabled="")
    expect(html).toContain('aria-label="Remove agent 1"');
    expect(html).toContain('aria-label="Remove agent 2"');
    expect(html).not.toContain('aria-label="Remove agent 1" disabled=""');
    expect(html).not.toContain('aria-label="Remove agent 2" disabled=""');

    // Add fallback is hidden because max candidates is 2
    expect(html).not.toContain('Add fallback');
  });
});

