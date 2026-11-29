import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  LOCAL_HOST_ID,
  formatHostDisplayPath,
  toVirtualRemotePath,
} from '../../../entities/ssh-host/public.js';
import {
  filterRepositoriesByHost,
  resetSharedHomeHostId,
  useHomeDraft,
  useHomeEntryFlow,
  type HomeDraft,
  type HomeEntryFlowResult,
} from '../../home/public.js';
import { toHostTargetPath, validRepositoryUrl } from '../model/ssh-project.js';

afterEach(() => {
  resetSharedHomeHostId();
});

describe('validRepositoryUrl', () => {
  it('accepts HTTPS, ssh://, and SCP-style SSH Git URLs', () => {
    expect(validRepositoryUrl('https://github.com/org/repo.git')).toBe(true);
    expect(validRepositoryUrl('https://github.com/org/repo')).toBe(true);
    expect(validRepositoryUrl('ssh://git@github.com/org/repo.git')).toBe(true);
    expect(validRepositoryUrl('git@github.com:org/repo.git')).toBe(true);
    expect(validRepositoryUrl('git@gitlab.com:group/subgroup/service.git')).toBe(true);
    expect(validRepositoryUrl('deploy@10.0.0.12:repos/backend')).toBe(true);
  });

  it('rejects malformed, unencrypted HTTP, traversal, or incomplete Git URLs', () => {
    expect(validRepositoryUrl('')).toBe(false);
    expect(validRepositoryUrl('http://github.com/org/repo.git')).toBe(false);
    expect(validRepositoryUrl('https://github.com/only-owner')).toBe(false);
    expect(validRepositoryUrl('git@github.com:')).toBe(false);
    expect(validRepositoryUrl('git@github.com:/absolute/not-scp.git')).toBe(false);
    expect(validRepositoryUrl('git@github.com:org/../secret.git')).toBe(false);
    expect(validRepositoryUrl('git@github.com:org/repo with spaces.git')).toBe(false);
  });
});

describe('remote path formatting and virtual path targeting', () => {
  const hostId = 'ssh_0123456789abcdef';

  it('formats virtual SSH paths cleanly for display and converts remote inputs without double-prefixing', () => {
    const virtual = toVirtualRemotePath(hostId, '/home/ubuntu/exec/repositories');
    expect(virtual).toBe('/__exec_ssh__/ssh_0123456789abcdef/home/ubuntu/exec/repositories');
    expect(formatHostDisplayPath(virtual)).toBe('/home/ubuntu/exec/repositories');

    expect(toHostTargetPath(hostId, '/home/ubuntu/app')).toBe(
      '/__exec_ssh__/ssh_0123456789abcdef/home/ubuntu/app',
    );
    expect(toHostTargetPath(hostId, virtual)).toBe(virtual);
    expect(toHostTargetPath(LOCAL_HOST_ID, '/Users/me/code/app')).toBe('/Users/me/code/app');
  });
});

describe('Home host switching draft preservation and repository filtering', () => {
  const hostA = 'ssh_1111222233334444';
  const hostB = 'ssh_aaaabbbbccccdddd';
  const repositories = [
    { id: 'repo_local', name: 'Local Repo', path: '/Users/me/local-repo' },
    { id: `${hostA}__repo_alpha`, name: 'Remote Alpha', path: `/__exec_ssh__/${hostA}/home/dev/alpha` },
    { id: `${hostB}__repo_beta`, name: 'Remote Beta', path: `/__exec_ssh__/${hostB}/home/dev/beta` },
  ];

  it('filters repositories strictly by selected host ID', () => {
    expect(filterRepositoriesByHost(repositories, LOCAL_HOST_ID).map((r) => r.id)).toEqual(['repo_local']);
    expect(filterRepositoriesByHost(repositories, hostA).map((r) => r.id)).toEqual([`${hostA}__repo_alpha`]);
    expect(filterRepositoriesByHost(repositories, hostB).map((r) => r.id)).toEqual([`${hostB}__repo_beta`]);
  });

  it('preserves pending prompt draft while clearing cross-host repository and unavailable agent selections', async () => {
    Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
    const container = document.createElement('div');
    const root = createRoot(container);
    let draft!: HomeDraft;
    let entry!: HomeEntryFlowResult;

    function Probe({ availableHarnessIds }: { availableHarnessIds?: readonly string[] }) {
      draft = useHomeDraft();
      entry = useHomeEntryFlow({
        repositories,
        selectedRepositoryId: draft.homeRepositoryId,
        selectedHostId: draft.homeHostId,
        availableHarnessIds,
        selectedBotId: draft.homeBotId,
        focusRequest: draft.homeComposerFocusRequest,
        homeAgent: draft.homeAgent,
        homeTerminalAgent: draft.homeTerminalAgent,
        homeWorkMode: draft.homeWorkMode,
        terminalAgents: [],
        setHomeAgent: draft.setHomeAgent,
        setHomeRepositoryId: draft.setHomeRepositoryId,
        setHomeTerminalAgent: draft.setHomeTerminalAgent,
        setHomeWorkMode: draft.setHomeWorkMode,
        onStartTerminalAgentFlow: vi.fn(),
        onStartLoop: vi.fn(),
        onStartBotFlow: vi.fn(async () => true),
        onStartFreeFlow: vi.fn(),
      });
      return null;
    }

    const pasted = [
      { kind: 'pasted-text' as const, id: 'p1', name: 'Pasted text.txt' as const, text: 'stack trace' },
    ];

    try {
      await act(async () => {
        root.render(React.createElement(Probe, { availableHarnessIds: ['codex', 'claude_code'] }));
      });

      await act(async () => {
        draft.seedPendingComposerDraft('Investigate memory spike', pasted);
        draft.setHomeRepositoryId('repo_local');
        draft.setHomeAgent({ harnessId: 'claude_code', modelId: 'sonnet' });
      });

      expect(entry.options.map((r) => r.id)).toEqual(['repo_local']);
      expect(entry.selectedRepositoryId).toBe('repo_local');

      // Switch Run on host to hostA where only 'codex' is available.
      await act(async () => {
        draft.setHomeHostId(hostA);
      });
      await act(async () => {
        root.render(React.createElement(Probe, { availableHarnessIds: ['codex'] }));
      });

      expect(draft.pendingComposerText).toBe('Investigate memory spike');
      expect(draft.pendingComposerPastedText).toEqual(pasted);
      expect(entry.options.map((r) => r.id)).toEqual([`${hostA}__repo_alpha`]);
      expect(entry.selectedRepositoryId).toBeNull();
      expect(draft.homeRepositoryId).toBeNull();
      expect(draft.homeAgent).toEqual({ harnessId: null, modelId: null });
    } finally {
      await act(async () => root.unmount());
    }
  });
});
