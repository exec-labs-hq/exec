import { describe, expect, it } from 'vitest';
import type { CanvasAgentResult, CanvasAgentStart } from '../agent/model/contracts.js';
import { CANVAS_COPY, runFailureCopy, startFailureCopy } from '../agent/model/failure-copy.js';
import { canvasTurnPrompt } from '../agent/model/prompt.js';
import { canStopCanvasRun, MAX_RESULTS, retainResults } from '../agent/model/run-state.js';
import { isChanged, parseRunSummary, resultStatus } from '../agent/model/run-summary.js';
import { freezeStart, MAX_SELECTION } from '../agent/model/start-request.js';

const hash = (n: number): string => n.toString(16).padStart(40, '0');
const start = (patch: Partial<CanvasAgentStart> = {}): CanvasAgentStart => ({
  projectId: 'cp_1', tabId: 'tab-1', threadId: 'thread-1', instruction: 'Design a hero',
  harnessId: 'codex', modelId: 'm', agentLabel: 'Codex', imageModel: 'openrouter:img',
  selection: [], ...patch,
});
const result = (tabId: string): CanvasAgentResult => ({
  runId: `run-${tabId}`, projectId: 'cp_1', tabId, status: 'completed', undone: false,
  summary: { created: 1, updated: 0, deleted: 0, images: [] }, activities: { items: [], omitted: 0, evicted: [] },
  message: null, completedAt: 1, request: start({ tabId }),
});

describe('Canvas agent models (new API specifications)', () => {
  it('validates run summaries without inventing an image-count limit', () => {
    const images = Array.from({ length: 100 }, (_, n) => hash(n));
    expect(parseRunSummary({ summary: { created: 1, updated: 2, deleted: 3, images } })?.images).toEqual(images);
    for (const bad of [
      { created: -1, updated: 0, deleted: 0, images: [] }, { created: 1.5, updated: 0, deleted: 0, images: [] },
      { created: Number.NaN, updated: 0, deleted: 0, images: [] }, { created: 0, updated: 0, deleted: 0, images: [hash(255).toUpperCase()] },
      { created: 0, updated: 0, deleted: 0, images: ['abc'] }, { created: 0, updated: 0, deleted: 0 },
      { created: '1', updated: 0, deleted: 0, images: [] },
    ]) expect(parseRunSummary({ summary: bad })).toBeNull();
    expect(parseRunSummary({})).toBeNull();
    expect(parseRunSummary(null)).toBeNull();
  });

  it('accepts an optional media extension on image entries and refuses any other suffix', () => {
    const entry = (images: string[]) => parseRunSummary({ summary: { created: 0, updated: 0, deleted: 0, images } });
    expect(entry([`${hash(1)}.png`, `${hash(2)}.webp`, hash(3)])?.images).toEqual([`${hash(1)}.png`, `${hash(2)}.webp`, hash(3)]);
    for (const bad of [`${hash(1)}.svg`, `${hash(1)}.PNG`, `${hash(1)}.`, `${hash(1)}.png.png`, `${hash(1)}/x.png`]) {
      expect(entry([bad])).toBeNull();
    }
  });

  it('maps outcomes to result statuses', () => {
    const zero = { created: 0, updated: 0, deleted: 0, images: [] };
    expect(resultStatus('completed', zero)).toBe('unchanged');
    expect(resultStatus('completed', { ...zero, images: [hash(1)] })).toBe('completed');
    expect(resultStatus('failed', zero)).toBe('failed');
    expect(resultStatus('stopped', { ...zero, created: 2 })).toBe('stopped');
    expect(isChanged(zero)).toBe(false);
  });

  it('retains a bounded set of results for open tabs only', () => {
    let results: Record<string, CanvasAgentResult> = {};
    for (let n = 0; n < MAX_RESULTS + 10; n += 1) results = retainResults(results, () => true, result(`t${n}`));
    expect(Object.keys(results)).toHaveLength(MAX_RESULTS);
    expect(results['t0']).toBeUndefined();
    expect(retainResults({ old: result('old') }, (id) => id !== 'old', result('new'))).toEqual({ new: result('new') });
    expect(retainResults({ same: result('same') }, () => true, { ...result('same'), runId: 'later' })['same']?.runId).toBe('later');
    expect(canStopCanvasRun('settling')).toBe(false);
    expect(canStopCanvasRun('blocked')).toBe(false);
    expect(canStopCanvasRun('designing')).toBe(true);
  });

  it('freezes an admissible request once and refuses inadmissible ones', () => {
    const chips = Array.from({ length: MAX_SELECTION }, (_, n) => ({ nodeId: `1:${n}`, label: 'Layer', kind: 'frame' as const }));
    const input = start({ selection: chips, placement: { at: { x: 4, y: 8 } } });
    const frozen = freezeStart(input);
    expect(frozen).not.toBeNull();
    expect(Object.isFrozen(frozen)).toBe(true);
    expect(Object.isFrozen(frozen?.selection)).toBe(true);
    expect(Object.isFrozen(frozen?.selection[0])).toBe(true);
    expect(Object.isFrozen(frozen?.placement?.at)).toBe(true);
    chips[0]!.label = 'changed later';
    expect(frozen?.selection[0]?.label).toBe('Layer');
    expect(freezeStart(start({ imageModel: null }))?.imageModel).toBeNull();
    expect(freezeStart(start({ selection: [...chips, chips[0]!] }))).toBeNull();
    expect(freezeStart(start({ placement: { at: { x: Number.NaN, y: 1 } } }))).toBeNull();
    expect(freezeStart(start({ placement: { at: { x: 1, y: Number.POSITIVE_INFINITY } } }))).toBeNull();
    expect(freezeStart(start({ instruction: '  ' }))).toBeNull();
    expect(freezeStart(start({ harnessId: '' }))).toBeNull();
    expect(freezeStart(start({ imageModel: ' ' }))).toBeNull();
    expect(freezeStart(start({ selection: [{ nodeId: '1:1', label: 'x', kind: 'video' as never }] }))).toBeNull();
  });

  it('builds a prompt from the frozen request, with a design-only variant', () => {
    const request = freezeStart(start({
      imageModelLabel: 'Nano Banana Pro',
      selection: [{ nodeId: '12:3', label: 'Hero\n"big"', kind: 'frame' }],
      placement: { at: { x: 10, y: 20 } },
    }))!;
    const prompt = canvasTurnPrompt({ request, title: 'My "canvas"\nname', runId: 'run-9' });
    expect(prompt).toContain('run id run-9');
    expect(prompt).toContain('Canvas: "My \'canvas\' name"');
    expect(prompt).toContain("Hero 'big' (frame, id 12:3)");
    expect(prompt).toContain('Nano Banana Pro (openrouter:img)');
    expect(prompt).toContain('x 10, y 20');
    expect(prompt).toContain('canvas_generation_status');
    expect(prompt).not.toContain('run_id on every');
    expect(prompt).toContain('canvas_open');
    expect(prompt.endsWith('The request: Design a hero')).toBe(true);
    const design = canvasTurnPrompt({ request: freezeStart(start({ imageModel: null }))!, title: 'T', runId: 'r' });
    expect(design).toContain('Selected: nothing');
    expect(design).toContain('Do not call canvas_generate_image');
    expect(design).not.toContain('canvas_generation_status');
    expect(design).not.toContain('Image model:');
    expect(canvasTurnPrompt({ request: freezeStart(start())!, title: 'T', runId: 'r' })).toContain('Image model: openrouter:img.');
    expect(`${prompt}${design}`).not.toContain('\u2014');
  });

  it('uses reviewed copy only', () => {
    expect(startFailureCopy('canvas_session_active')).toBe(CANVAS_COPY.active);
    expect(startFailureCopy('unsupported_capability')).toBe(CANVAS_COPY.unsupported);
    expect(startFailureCopy('host_unresponsive')).toBe(CANVAS_COPY.timeout);
    expect(startFailureCopy('internal')).toBe(CANVAS_COPY.start);
    expect(startFailureCopy(null)).toBe(CANVAS_COPY.start);
    expect(runFailureCopy(' ')).toBe('The agent could not finish. Try again.');
    for (const copy of Object.values(CANVAS_COPY)) {
      expect(copy).not.toMatch(/sidecar|local service|handshake|transport|rejected|bridge|\u2014/i);
    }
  });
});
