import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { StudioCanvasTool, StudioGenerationEvent, StudioRunActivityEvent } from '../../../platform/tauri/studio/activity.js';
import { isRunActivity } from '../agent/model/run-signal-validation.js';
import { createCanvasRunSignals } from '../agent/model/run-signals.js';

const flags = { blocked: false, settling: false, waiting: false };
const call = (patch: Partial<StudioRunActivityEvent> = {}): StudioRunActivityEvent => ({
  projectId: 'cp_1', runId: 'run-1', callId: 'c1', tool: 'canvas_read', effect: 'read', state: 'started', ...patch,
});
const gen = (patch: Partial<StudioGenerationEvent> = {}): StudioGenerationEvent => ({
  projectId: 'cp_1', runId: 'run-1', generationId: 'g1', state: 'running', done: 0, total: 2, model: 'img-a', ...patch,
});
const fresh = () => createCanvasRunSignals('cp_1', 'run-1');

describe('canvas run signals', () => {
  it('starts in starting and maps in-flight tool effects to phases', () => {
    const s = fresh();
    expect(s.snapshot(flags).phase).toBe('starting');
    expect(s.activity(call())).toBe(true);
    expect(s.snapshot(flags).phase).toBe('reading');
    s.activity(call({ callId: 'c2', tool: 'canvas_update', effect: 'write' }));
    expect(s.snapshot(flags).phase).toBe('designing');
    s.activity(call({ callId: 'c3', tool: 'canvas_generate_image', effect: 'external' }));
    expect(s.snapshot(flags).phase).toBe('generating');
  });

  it('drops foreign identities, malformed events and mismatched effects', () => {
    const s = fresh();
    expect(s.activity(call({ projectId: 'other' }))).toBe(false);
    expect(s.activity(call({ runId: 'run-2' }))).toBe(false);
    expect(s.activity(call({ effect: 'write' }))).toBe(false);
    expect(s.activity({ ...call(), extra: 1 } as unknown as StudioRunActivityEvent)).toBe(false);
    expect(s.generation(gen({ runId: undefined }))).toBe(false);
    expect(s.generation(gen({ done: 3, total: 2 }))).toBe(false);
    expect(s.generation(gen({ total: 5 }))).toBe(false);
    expect(s.generation(gen({ model: '' }))).toBe(false);
    expect(s.snapshot(flags)).toEqual({ phase: 'starting', generation: null });
  });

  it('a finish without its start invents no work and a repeated start is refused', () => {
    const s = fresh();
    expect(s.activity(call({ state: 'finished' }))).toBe(false);
    expect(s.activity(call())).toBe(true);
    expect(s.activity(call())).toBe(false);
    expect(s.activity(call({ state: 'finished' }))).toBe(true);
    expect(s.snapshot(flags).phase).toBe('reading');
  });

  it('flags override with blocked, settling, waiting priority', () => {
    const s = fresh();
    s.activity(call());
    expect(s.snapshot({ blocked: true, settling: true, waiting: true }).phase).toBe('blocked');
    expect(s.snapshot({ blocked: false, settling: true, waiting: true }).phase).toBe('settling');
    expect(s.snapshot({ ...flags, waiting: true }).phase).toBe('waiting');
  });

  it('reports the latest active generation with its own counts and model', () => {
    const s = fresh();
    s.activity(call({ tool: 'canvas_generate_image', effect: 'external' }));
    s.generation(gen({ generationId: 'g1', model: 'img-a', done: 1, total: 2 }));
    s.generation(gen({ generationId: 'g2', model: 'img-b', done: 0, total: 3, state: 'pending' }));
    expect(s.snapshot(flags).generation).toEqual({ done: 0, total: 3, model: 'img-b' });
  });

  it('refuses regressing counts, model changes and updates to terminal generations', () => {
    const s = fresh();
    s.generation(gen({ done: 1 }));
    expect(s.generation(gen({ done: 0 }))).toBe(false);
    expect(s.generation(gen({ model: 'img-b' }))).toBe(false);
    expect(s.generation(gen({ state: 'done', done: 2 }))).toBe(true);
    expect(s.generation(gen({ state: 'running', done: 2 }))).toBe(false);
  });

  it('shows placing only when a done generation followed the latest tool start', () => {
    const s = fresh();
    s.activity(call({ tool: 'canvas_generate_image', effect: 'external' }));
    s.generation(gen());
    s.activity(call({ tool: 'canvas_generate_image', effect: 'external', state: 'finished' }));
    s.generation(gen({ state: 'done', done: 2 }));
    expect(s.snapshot(flags).phase).toBe('placing');
    s.activity(call({ callId: 'c9', tool: 'canvas_update', effect: 'write' }));
    expect(s.snapshot(flags).phase).toBe('designing');
  });

  it('a late completion of an older job does not replace newer work', () => {
    const s = fresh();
    s.generation(gen({ generationId: 'old' }));
    s.activity(call({ callId: 'c2', tool: 'canvas_update', effect: 'write' }));
    s.generation(gen({ generationId: 'old', state: 'done', done: 2 }));
    expect(s.snapshot(flags).phase).toBe('designing');
  });

  it('bounds generations to eight and calls to sixty-four without displacing active work', () => {
    const s = fresh();
    for (let i = 0; i < 8; i += 1) expect(s.generation(gen({ generationId: `g${i}` }))).toBe(true);
    expect(s.generation(gen({ generationId: 'g8' }))).toBe(false);
    s.generation(gen({ generationId: 'g0', state: 'done', done: 2 }));
    expect(s.generation(gen({ generationId: 'g8' }))).toBe(true);
    for (let i = 0; i < 64; i += 1) expect(s.activity(call({ callId: `k${i}` }))).toBe(true);
    expect(s.activity(call({ callId: 'k64' }))).toBe(false);
    s.activity(call({ callId: 'k0', state: 'finished' }));
    expect(s.activity(call({ callId: 'k64' }))).toBe(true);
  });

  it('clear retires the owner permanently', () => {
    const s = fresh();
    s.activity(call());
    s.clear();
    expect(s.activity(call({ callId: 'late' }))).toBe(false);
    expect(s.generation(gen())).toBe(false);
    expect(s.snapshot(flags).phase).toBe('starting');
  });

  it('admits run-activity for every tool in CANVAS_TOOLS including timeline, media, audio, and discovery doors', () => {
    const rustSource = readFileSync(
      resolve(__dirname, '../../../../src-tauri/crates/exec-mcp-protocol/src/canvas.rs'),
      'utf8',
    );
    const block = rustSource.split('pub const CANVAS_TOOLS')[1]?.split('];')[0] ?? '';
    const rustTools = [...block.matchAll(/"((?:canvas|video)_[a-z_]+)"/gu)].map((m) => m[1]);
    expect(rustTools).toHaveLength(44);
    expect(rustTools).toContain('video_open');
    expect(rustTools).toContain('video_generate_audio');
    expect(rustTools).toContain('video_media_transcribe');
    expect(rustTools).toContain('video_motion_write');
    expect(rustTools).toContain('video_motion_blocks');
    expect(rustTools).toContain('video_motion_check');
    expect(rustTools).toContain('video_timeline_look');
    expect(rustTools).toContain('video_render_start');
    expect(rustTools).toContain('video_render_status');
    expect(rustTools).toContain('video_render_cancel');

    const expectedEffects: Record<string, StudioRunActivityEvent['effect']> = {
      canvas_selection: 'read',
      canvas_tools: 'read',
      canvas_tool_schema: 'read',
      canvas_call: 'read',
      canvas_apply: 'write',
      video_media_probe: 'read',
      video_media_frame: 'write',
      video_media_import: 'write',
      video_timeline_read: 'read',
      video_timeline_edit: 'write',
      video_motion_write: 'write',
      video_motion_blocks: 'read',
      video_motion_check: 'read',
      video_timeline_look: 'read',
      video_render_start: 'external',
      video_render_status: 'read',
      video_render_cancel: 'write',
      video_generate_audio: 'external',
      video_generate: 'external',
      video_project_package: 'external',
      video_media_transcribe: 'external',
    };

    const s = fresh();
    for (const [index, [tool, effect]] of Object.entries(expectedEffects).entries()) {
      const event = {
        projectId: 'cp_1',
        runId: 'run-1',
        callId: `door-${index}`,
        tool: tool as StudioCanvasTool,
        effect,
        state: 'started' as const,
      };
      expect(isRunActivity(event), `${tool} (${effect})`).toBe(true);
      expect(s.activity(event), `${tool} admitted`).toBe(true);
    }
    expect(s.snapshot(flags).phase).toBe('generating');

    for (const tool of rustTools) {
      const accepted = (['read', 'write', 'external'] as const).filter((effect) =>
        isRunActivity({
          projectId: 'cp_1',
          runId: 'run-1',
          callId: `check-${tool}`,
          tool,
          effect,
          state: 'started',
        }),
      );
      expect(accepted, `${tool} should match exactly one effect`).toHaveLength(1);
    }
  });
});
