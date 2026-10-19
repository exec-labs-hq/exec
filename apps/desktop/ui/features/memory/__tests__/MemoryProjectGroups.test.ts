import { describe, expect, it } from 'vitest';
import { groupByMemoryProject } from '../model/project-groups.js';

describe('memory project grouping', () => {
  it('groups project records by their known display names and globals separately', () => {
    const groups = groupByMemoryProject(
      [
        { id: 'one', projectId: 'proj_a' },
        { id: 'two', projectId: null },
        { id: 'three', projectId: 'proj_a' },
        { id: 'four', projectId: 'proj_unknown' },
      ],
      [{ project_id: 'proj_a', display_name: 'App', memory_count: 0, candidate_count: 0, trajectory_count: 0, processing_count: 0 }],
    );

    expect(groups).toEqual([
      { projectId: 'proj_a', name: 'App', items: [{ id: 'one', projectId: 'proj_a' }, { id: 'three', projectId: 'proj_a' }] },
      { projectId: null, name: 'Across projects', items: [{ id: 'two', projectId: null }] },
      { projectId: 'proj_unknown', name: 'Unnamed project', items: [{ id: 'four', projectId: 'proj_unknown' }] },
    ]);
  });

  it('merges same-named project scopes into one clean project group without ID suffixes and resolves checkout paths', () => {
    const groups = groupByMemoryProject(
      [
        { id: 'one', projectId: 'proj_11111111' },
        { id: 'two', projectId: 'proj_22222222' },
        { id: 'three', projectId: 'proj_unlisted', path: '/Users/dev/vox/.exec/memory/note.md' },
      ],
      [
        { project_id: 'proj_11111111', display_name: 'vox', memory_count: 1, candidate_count: 0, trajectory_count: 0, processing_count: 0 },
        { project_id: 'proj_22222222', display_name: 'vox', memory_count: 1, candidate_count: 0, trajectory_count: 0, processing_count: 0 },
      ],
    );

    expect(groups).toEqual([
      {
        projectId: 'proj_11111111',
        name: 'vox',
        items: [
          { id: 'one', projectId: 'proj_11111111' },
          { id: 'two', projectId: 'proj_22222222' },
          { id: 'three', projectId: 'proj_unlisted', path: '/Users/dev/vox/.exec/memory/note.md' },
        ],
      },
    ]);
  });
});
