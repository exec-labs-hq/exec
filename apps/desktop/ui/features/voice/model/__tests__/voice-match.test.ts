import { expect, test, vi } from 'vitest';
import { matchName } from '../voice-match.js';
import { runVoiceTool, type VoiceToolContext } from '../voice-tools.js';

test.each([['MuZe', 'Muse'], ['Curser', 'Cursor'], ['Kimmy', 'Kimi'], ['Exact', 'Exec']])(
  'an exact project named %s wins over the homophone %s', (requested, alias) => {
    const projects = [alias, requested].map((repositoryName, index) => ({
      repositoryName, repositoryId: `repo-${index}`, threadId: `thread-${index}`,
    }));
    const chooseDestination = vi.fn();
    const context: VoiceToolContext = {
      destination: { kind: 'tasks' }, projects, ready: [], agentPick: null,
      chooseDestination, chooseAgent: vi.fn(),
    };
    for (const query of [requested, `the ${requested} project`]) {
      expect(runVoiceTool('switch_project', { project: query }, context)).toMatchObject({
        ok: true, workGoesTo: requested,
      });
      expect(chooseDestination).toHaveBeenLastCalledWith({
        kind: 'project', repositoryId: 'repo-1', repositoryName: requested,
      });
    }
  },
);

test('a full exact name wins before stripping generic filler words', () => {
  const names = ['Muse', 'Muse Project'];
  expect(matchName('Muse Project', names, name => name)).toEqual({ kind: 'one', item: 'Muse Project' });
});
