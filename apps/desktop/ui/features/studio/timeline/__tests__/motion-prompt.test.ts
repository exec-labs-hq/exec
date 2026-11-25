import type { MotionClip } from 'exec-video/model';
import { describe, expect, it } from 'vitest';
import { buildAskAgentMotionPrompt } from '../model/motion-prompt.js';

describe('buildAskAgentMotionPrompt', () => {
  it('names the clip and tells the agent to read its source and write with the version it read', () => {
    const clip = { id: 'mot_mid', name: 'Demo\u0000\n beat', blockId: 'ui-demo', revision: 3 } as MotionClip;
    const prompt = buildAskAgentMotionPrompt(clip);
    expect(prompt).toContain('"Demo beat"');
    expect(prompt).toContain('clip id mot_mid, block ui-demo, revision 3');
    expect(prompt).toContain('video_timeline_read {clip, source: true}');
    expect(prompt).toContain('expected_version');
    expect(prompt).toContain('ask before using allow_discard');
    expect(prompt.endsWith('My request: ')).toBe(true);
  });
});
