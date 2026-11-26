import { describe, expect, it } from 'vitest';
import type { Timeline } from 'exec-video/model';
import { canvasChatContext } from '../composer/model/chat-context.js';
import { summarizeTimeline, timelineContextLine } from '../composer/model/timeline-context.js';

const clip = (id: string, extra: Record<string, unknown> = {}) => ({ id, type: 'media', ...extra });
const timeline = {
  settings: { width: 1080, height: 1920, fps: 30 },
  tracks: [
    { id: 'v', kind: 'video', name: 'Shots' }, { id: 'm', kind: 'music', name: 'Music' },
    { id: 'mo', kind: 'motion', name: 'Motion' }, { id: 'v2', kind: 'video', name: 'B' },
  ],
  clips: [
    { ...clip('a'), track: 'v', start: 0, dur: 90 }, { ...clip('b', { pending: 'gen_1' }), track: 'v', start: 90, dur: 60 },
    { ...clip('c', { pending: 'gen_2' }), track: 'm', start: 0, dur: 150 }, { id: 'd', type: 'motion', track: 'mo', start: 30, dur: 30 },
  ],
} as unknown as Timeline;
const base = { title: 'Reel', projectId: 'cp_1', draft: false, snapshot: null };

describe('timeline summary for the chat context', () => {
  it('counts tracks by kind, clips, pending clips and the end frame', () => {
    expect(summarizeTimeline(timeline)).toEqual({
      width: 1080, height: 1920, fps: 30, durationF: 150, clips: 4, pending: 2,
      tracks: { video: 2, music: 1, motion: 1 },
    });
  });

  it('is absent for an empty timeline so a plain design canvas adds no noise', () => {
    expect(summarizeTimeline({ settings: { width: 1920, height: 1080, fps: 30 }, tracks: [], clips: [] } as unknown as Timeline)).toBeNull();
  });

  it('formats one bounded line with settings, counts and pending', () => {
    const line = timelineContextLine(summarizeTimeline(timeline)!);
    expect(line).toContain('1080x1920');
    expect(line).toContain('30 fps');
    expect(line).toContain('5.0 s');
    expect(line).toContain('2 video, 1 music, 1 motion');
    expect(line).toContain('4 clips');
    expect(line).toContain('2 pending');
    expect(line.length).toBeLessThan(300);
  });

  it('is carried by the canvas chat context with selection kinds, and PR 30 draft context stays', () => {
    const item = canvasChatContext({
      ...base, draft: true,
      timeline: summarizeTimeline(timeline),
      snapshot: { chips: [
        { nodeId: '1:2', label: 'Hero', kind: 'image' }, { nodeId: '1:3', label: 'Logo', kind: 'image' }, { nodeId: '1:4', label: 'Frame', kind: 'frame' },
      ], placement: null, overLimit: false } as never,
    });
    expect(item.text).toContain('Timeline: 1080x1920');
    expect(item.text).toContain('Selection kinds: 2 image, 1 frame');
    expect(item.text).toContain('private draft');
    expect(item.text).toContain('read_drawing');
    expect(item.text).toContain('exec-video-guide');
  });

  it('omits the timeline lines when there is no timeline', () => {
    const item = canvasChatContext({ ...base, timeline: null });
    expect(item.text).not.toContain('Timeline:');
    expect(item.text).not.toContain('Selection kinds');
  });
});

describe('the chat context from the video editor', () => {
  it('names the editor and its video skill, and leaves out canvas drawing and the invisible canvas selection', () => {
    const item = canvasChatContext({
      ...base, surface: 'editor', draft: true, timeline: summarizeTimeline(timeline),
      snapshot: { chips: [{ nodeId: '1:2', label: 'Hero', kind: 'image' }], placement: null, overLimit: false } as never,
    });
    expect(item.detail).toBe('Video: Reel (private draft)');
    expect(item.text).toContain('Exec video editor for "Reel"');
    expect(item.text).toContain('exec-video-guide');
    expect(item.text).toContain('private draft');
    expect(item.text).toContain('Timeline: 1080x1920');
    expect(item.text).not.toContain('read_drawing');
    expect(item.text).not.toContain('Selected:');
  });

  it('keeps the canvas wording, drawing guidance and selection on the design canvas', () => {
    const item = canvasChatContext({ ...base, snapshot: null });
    expect(item.detail).toBe('Canvas: Reel');
    expect(item.text).toContain('Exec Canvas "Reel"');
    expect(item.text).toContain('read_drawing');
    expect(item.text).toContain('Selected: nothing');
  });
});
