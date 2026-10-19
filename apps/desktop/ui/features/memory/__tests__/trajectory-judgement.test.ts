import { describe, expect, it } from 'vitest';
import {
  gateReasonCopy,
  parseTrajectoryJudgement,
  scoreBand,
} from '../model/trajectory-judgement.js';

describe('trajectory judgement', () => {
  it('reads the persisted L1-L3 envelope without trusting malformed values', () => {
    const judgement = parseTrajectoryJudgement({
      triage: {
        triage: { outcome: 'succeeded', reusable: 0.71, evidence: 0.4 },
        answers: { answers: { outcome: { confidence: 0.8 } } },
      },
    });

    expect(judgement).toMatchObject({ outcome: 'succeeded', reusable: 0.71, evidence: 0.4, outcomeConfidence: 0.8 });
    expect(scoreBand(judgement?.reusable)).toBe('High');
    expect(scoreBand(judgement?.evidence)).toBe('Medium');
    expect(parseTrajectoryJudgement({ reusable: 'high' })).toBeNull();
  });

  it('parses raw JSON string judgements cleanly', () => {
    const judgement = parseTrajectoryJudgement('{"gate_reason":"too_small"}');
    expect(judgement?.gateReason).toBe('too_small');
  });

  it('turns stored gate reasons into approved plain-language copy', () => {
    expect(gateReasonCopy({ kind: 'task_not_succeeded' })).toBe("The task didn't finish.");
    expect(gateReasonCopy('low_reuse_or_evidence')).toBe('Not enough to back a lesson.');
    expect(gateReasonCopy('too_small')).toBe('Event count less than 6.');
  });
});
