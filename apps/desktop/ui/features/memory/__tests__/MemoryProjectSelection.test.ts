import { describe, expect, it } from 'vitest';
import {
  decodeProjectSelection,
  defaultProjectSelection,
  encodeProjectSelection,
} from '../model/project-selection.js';

describe('memory project selection', () => {
  it('preserves an explicit all-project choice and rejects malformed storage', () => {
    expect(decodeProjectSelection('all')).toBeNull();
    expect(decodeProjectSelection('project:proj_a')).toBe('proj_a');
    expect(decodeProjectSelection('project:')).toBeUndefined();
    expect(decodeProjectSelection('unexpected')).toBeUndefined();
  });

  it('uses the active workspace project only when there is no remembered choice', () => {
    expect(defaultProjectSelection(undefined, 'proj_current')).toBe('proj_current');
    expect(defaultProjectSelection(null, 'proj_current')).toBeNull();
    expect(defaultProjectSelection('proj_saved', 'proj_current')).toBe('proj_saved');
    expect(encodeProjectSelection(null)).toBe('all');
    expect(encodeProjectSelection('proj_saved')).toBe('project:proj_saved');
  });
});
