import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { CandidateReviewCard } from '../components/CandidateReviewCard.js';
import type { MemoryCandidateRecord } from '../model/types.js';

describe('CandidateReviewCard', () => {
  it('shows a relative time for real daemon timestamps in epoch seconds', () => {
    const candidate: MemoryCandidateRecord = {
      id: 'candidate-1',
      scope_kind: 'project',
      scope_id: 'project-1',
      title: 'Use the project setup script',
      body: 'Run setup before installing dependencies.',
      labels: [],
      refs: [],
      status: 'pending',
      origin: 'scan', relation: 'new', confidence_level: 'high',
      confidence: 0.9,
      created_at: Math.floor(Date.now() / 1000) - 3_600,
      writer_harness_id: 'claude_code',
    };

    const html = renderToStaticMarkup(createElement(CandidateReviewCard, {
      candidate,
      onClick: () => {},
    }));

    expect(html).toContain('1h ago');
    expect(html).toContain('alt="Claude Code"');
    expect(html).not.toContain('Drafted by');
    expect(html).not.toContain(candidate.body);

    const piHtml = renderToStaticMarkup(createElement(CandidateReviewCard, {
      candidate: { ...candidate, writer_harness_id: 'pi' },
      onClick: () => {},
    }));
    expect(piHtml).toContain('alt="Pi"');
    expect(piHtml).toContain('pi.svg');
    expect(piHtml).not.toContain('group-hover:text-primary');
    expect(piHtml).toContain('type-caption font-semibold text-foreground');
  });
});
