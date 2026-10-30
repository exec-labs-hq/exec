import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { WorkerSettledCard } from '../WorkerSettledCard.js';

describe('WorkerSettledCard', () => {
  it('renders terminated worker badge and explanatory message', () => {
    const html = renderToStaticMarkup(
      createElement(WorkerSettledCard, {
        displayName: 'Investigator',
        title: 'Inspect hooks architecture',
        liveness: 'failed',
        failureCode: 'terminated_by_signal',
      }),
    );

    expect(html).toContain('Inspect hooks architecture');
    expect(html).toContain('Interrupted');
    expect(html).toContain('The agent stopped before completing this task.');
  });

  it('renders completed badge when task succeeded', () => {
    const html = renderToStaticMarkup(
      createElement(WorkerSettledCard, {
        displayName: 'Investigator',
        title: 'Inspect hooks architecture',
        liveness: 'ready',
      }),
    );

    expect(html).toContain('Completed');
    expect(html).toContain('The agent finished its delegated task.');
  });

  it('renders the durable worker report after the terminal process is gone', () => {
    const html = renderToStaticMarkup(
      createElement(WorkerSettledCard, {
        displayName: 'Investigator',
        title: 'Inspect hooks architecture',
        liveness: 'ready',
        report: 'The hooks directory has one submission hook and one consumer.',
        reportSource: 'explicit',
      }),
    );

    expect(html).toContain('Latest report');
    expect(html).toContain('The hooks directory has one submission hook and one consumer.');
  });

  it('labels a captured fallback message separately from an explicit report', () => {
    const html = renderToStaticMarkup(
      createElement(WorkerSettledCard, {
        displayName: 'Investigator',
        title: 'Inspect hooks architecture',
        liveness: 'ready',
        report: 'The worker ended before filing an explicit report.',
        reportSource: 'fallback',
      }),
    );

    expect(html).toContain('Captured final message');
    expect(html).not.toContain('Latest report');
  });

  it('renders close button when onClose is provided', () => {
    const html = renderToStaticMarkup(
      createElement(WorkerSettledCard, {
        displayName: 'Investigator',
        title: 'Inspect hooks architecture',
        liveness: 'failed',
        failureCode: 'terminated_by_signal',
        onClose: () => undefined,
      }),
    );

    expect(html).toContain('Close tab');
  });

  it('explains an unsupported capability without exposing a raw failure code', () => {
    const html = renderToStaticMarkup(createElement(WorkerSettledCard, {
      displayName: 'Investigator', title: 'Inspect hooks architecture',
      liveness: 'failed', failureCode: 'unsupported_capability',
    }));
    expect(html).toContain('This agent doesn&#x27;t support the capabilities this task needs.');
    expect(html).not.toContain('unsupported_capability');
    expect(html).toContain('Choose a different agent');
  });
});
