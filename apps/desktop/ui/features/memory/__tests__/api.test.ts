import { describe, expect, it, vi } from 'vitest';
import * as client from '../api/client.js';

const mocks = vi.hoisted(() => ({ invokeFinite: vi.fn() }));
vi.mock('../../../platform/tauri/client.js', () => ({
  invokeFinite: mocks.invokeFinite,
}));

describe('Memory API Client', () => {
  it('invokes memory_overview', async () => {
    mocks.invokeFinite.mockResolvedValueOnce({
      health: 'ready',
      pending_candidate_count: 3,
      total_stored_bytes: 1024,
      active_memory_count: 5,
      total_trajectory_count: 10,
    });
    const res = await client.fetchMemoryOverview();
    expect(mocks.invokeFinite).toHaveBeenCalledWith('memory_overview', {});
    expect(res.pending_candidate_count).toBe(3);
  });

  it('invokes memory_search', async () => {
    mocks.invokeFinite.mockResolvedValueOnce({ results: [], truncated: false });
    await client.searchMemories({ query: 'test' });
    expect(mocks.invokeFinite).toHaveBeenCalledWith('memory_search', { query: 'test' });
  });

  it('routes Personal notes to their explicit SSH host even without a project scope', async () => {
    const hostId = 'ssh_0123456789abcdef';
    const memoryId = `${hostId}__m1`;
    const note = {
      title: 'Personal note',
      body: 'Remember this on the selected host.',
      scope_kind: 'user_global' as const,
      scope_id: null,
      operation_id: 'op-1',
    };
    mocks.invokeFinite.mockResolvedValueOnce({ id: memoryId });
    await client.createMemory({ ...note, hostId });
    expect(mocks.invokeFinite).toHaveBeenLastCalledWith('ssh_host_invoke', {
      host_id: hostId, operation: 'memory_create', payload: note,
    });
    mocks.invokeFinite.mockResolvedValueOnce({ memory: { id: memoryId } });
    await client.getMemory(memoryId, 'local-project');
    expect(mocks.invokeFinite).toHaveBeenLastCalledWith('ssh_host_invoke', {
      host_id: hostId, operation: 'memory_get', payload: { memory_id: memoryId },
    });
    mocks.invokeFinite.mockResolvedValueOnce({ id: memoryId });
    await client.updateMemory({ ...note, memory_id: memoryId });
    expect(mocks.invokeFinite).toHaveBeenLastCalledWith('ssh_host_invoke', {
      host_id: hostId, operation: 'memory_update', payload: { ...note, memory_id: memoryId },
    });
    mocks.invokeFinite.mockResolvedValueOnce({ memories: [{ id: memoryId }] });
    await client.listMemories({ hostId });
    expect(mocks.invokeFinite).toHaveBeenLastCalledWith('ssh_host_invoke', {
      host_id: hostId, operation: 'memory_list', payload: {},
    });
  });

  it('invokes memory_get', async () => {
    mocks.invokeFinite.mockResolvedValueOnce({ memory: { id: 'm1' }, evidence: [] });
    await client.getMemory('m1');
    expect(mocks.invokeFinite).toHaveBeenCalledWith('memory_get', { memory_id: 'm1' });
  });

  it('invokes memory_create', async () => {
    mocks.invokeFinite.mockResolvedValueOnce({ id: 'm_new' });
    await client.createMemory({
      operation_id: 'op_1',
      title: 'T',
      body: 'B',
      labels: ['pnpm'],
      applies_when: 'Always',
      refs: ['package.json'],
      scope_kind: 'project',
      scope_id: 'p1',
    });
    expect(mocks.invokeFinite).toHaveBeenCalledWith('memory_create', {
      operation_id: 'op_1',
      title: 'T',
      body: 'B',
      labels: ['pnpm'],
      applies_when: 'Always',
      refs: ['package.json'],
      scope_kind: 'project',
      scope_id: 'p1',
    });
  });

  it('invokes memory_update', async () => {
    mocks.invokeFinite.mockResolvedValueOnce({ id: 'm1' });
    await client.updateMemory({
      memory_id: 'm1',
      title: 'T',
      body: 'B',
      scope_kind: 'project',
      scope_id: 'p1',
    });
    expect(mocks.invokeFinite).toHaveBeenCalledWith('memory_update', {
      memory_id: 'm1',
      title: 'T',
      body: 'B',
      scope_kind: 'project',
      scope_id: 'p1',
    });
  });

  it('invokes memory_archive, memory_restore, and memory_list', async () => {
    mocks.invokeFinite.mockResolvedValueOnce({ id: 'm1' });
    await client.archiveMemory('m1');
    expect(mocks.invokeFinite).toHaveBeenCalledWith('memory_archive', { memory_id: 'm1' });

    mocks.invokeFinite.mockResolvedValueOnce({ id: 'm1' });
    await client.restoreMemory('m1');
    expect(mocks.invokeFinite).toHaveBeenCalledWith('memory_restore', { memory_id: 'm1' });

    mocks.invokeFinite.mockResolvedValueOnce({ memories: [], counts: { active: 0, archived: 0, all: 0 } });
    await client.listMemories({ status: 'active', query: 'pnpm', project_id: 'p1', limit: 20 });
    expect(mocks.invokeFinite).toHaveBeenCalledWith('memory_list', {
      status: 'active', query: 'pnpm', project_id: 'p1', limit: 20,
    });
  });

  it('invokes memory_feedback', async () => {
    mocks.invokeFinite.mockResolvedValueOnce({ recorded: true });
    await client.submitMemoryFeedback({ memory_id: 'm1', rating: 'helpful' });
    expect(mocks.invokeFinite).toHaveBeenCalledWith('memory_feedback', {
      memory_id: 'm1',
      rating: 'helpful',
    });
  });

  it('invokes memory_candidate_list, get, update, approve, dismiss', async () => {
    mocks.invokeFinite.mockResolvedValueOnce({ candidates: [] });
    await client.listCandidates({ status: 'pending' });
    expect(mocks.invokeFinite).toHaveBeenCalledWith('memory_candidate_list', { status: 'pending' });

    mocks.invokeFinite.mockResolvedValueOnce({ candidate: { id: 'c1' }, evidence: [] });
    await client.getCandidate('c1');
    expect(mocks.invokeFinite).toHaveBeenCalledWith('memory_candidate_get', { candidate_id: 'c1' });

    mocks.invokeFinite.mockResolvedValueOnce({ id: 'c1' });
    await client.updateCandidate({
      candidate_id: 'c1',
      title: 'T2',
      body: 'B2',
      scope_kind: 'user_global',
      scope_id: null,
    });
    expect(mocks.invokeFinite).toHaveBeenCalledWith('memory_candidate_update', {
      candidate_id: 'c1',
      title: 'T2',
      body: 'B2',
      scope_kind: 'user_global',
      scope_id: null,
    });

    mocks.invokeFinite.mockResolvedValueOnce({ id: 'm1' });
    await client.approveCandidate({ candidate_id: 'c1' });
    expect(mocks.invokeFinite).toHaveBeenCalledWith('memory_candidate_approve', {
      candidate_id: 'c1',
    });

    mocks.invokeFinite.mockResolvedValueOnce({ dismissed: true });
    await client.dismissCandidate('c1');
    expect(mocks.invokeFinite).toHaveBeenCalledWith('memory_candidate_dismiss', {
      candidate_id: 'c1',
    });
  });

  it('invokes trajectory and source operations', async () => {
    mocks.invokeFinite.mockResolvedValueOnce({ trajectories: [] });
    await client.listTrajectories();
    expect(mocks.invokeFinite).toHaveBeenCalledWith('memory_trajectory_list', {});

    mocks.invokeFinite.mockResolvedValueOnce({ trajectory: { id: 't1' }, events: [] });
    await client.getTrajectory('t1');
    expect(mocks.invokeFinite).toHaveBeenCalledWith('memory_trajectory_get', { trajectory_id: 't1' });

    mocks.invokeFinite.mockResolvedValueOnce({ trajectory: { id: 't1' }, events: [] });
    await client.getTrajectory('t1', { limit: 20, cursor: '20:e20' });
    expect(mocks.invokeFinite).toHaveBeenLastCalledWith('memory_trajectory_get', {
      trajectory_id: 't1',
      limit: 20,
      cursor: '20:e20',
    });

    mocks.invokeFinite.mockResolvedValueOnce([]);
    await client.listSources();
    expect(mocks.invokeFinite).toHaveBeenCalledWith('memory_source_list', {});

    mocks.invokeFinite.mockResolvedValueOnce({ id: 's1' });
    await client.configureSource({ source_id: 's1', enabled: true });
    expect(mocks.invokeFinite).toHaveBeenCalledWith('memory_source_configure', {
      source_id: 's1',
      enabled: true,
    });

    mocks.invokeFinite.mockResolvedValueOnce({ id: 's1' });
    await client.refreshSource('s1');
    expect(mocks.invokeFinite).toHaveBeenCalledWith('memory_source_refresh', { source_id: 's1' });

    mocks.invokeFinite.mockResolvedValueOnce({ purged: true });
    await client.deleteSourceData('s1');
    expect(mocks.invokeFinite).toHaveBeenCalledWith('memory_source_data_delete', { source_id: 's1' });

    mocks.invokeFinite.mockResolvedValueOnce({ id: 's1' });
    await client.configureSourceMcp('s1');
    expect(mocks.invokeFinite).toHaveBeenCalledWith('memory_source_mcp_configure', { source_id: 's1' });

    mocks.invokeFinite.mockResolvedValueOnce({ phase: 'scanning' });
    await client.startImport('s1');
    expect(mocks.invokeFinite).toHaveBeenCalledWith('memory_import_start', { source_id: 's1' });

    mocks.invokeFinite.mockResolvedValueOnce({ phase: 'cancelled' });
    await client.cancelImport('s1');
    expect(mocks.invokeFinite).toHaveBeenCalledWith('memory_import_cancel', { source_id: 's1' });

    mocks.invokeFinite.mockResolvedValueOnce({ phase: 'completed' });
    await client.getImportStatus('s1');
    expect(mocks.invokeFinite).toHaveBeenCalledWith('memory_import_status', { source_id: 's1' });

    mocks.invokeFinite.mockResolvedValueOnce({ reindexing: true });
    await client.startReindex();
    expect(mocks.invokeFinite).toHaveBeenCalledWith('memory_reindex_start', {});
  });

  it('invokes finite local settings operations with a patch envelope', async () => {
    mocks.invokeFinite.mockResolvedValue({ version: 1 });
    await client.getMemorySettings();
    await client.updateMemorySettings({ lessons_per_day: 25 });

    expect(mocks.invokeFinite.mock.calls.slice(-2)).toEqual([
      ['memory_settings_get', {}],
      ['memory_settings_update', { patch: { lessons_per_day: 25 } }],
    ]);
  });

  it('invokes finite Processing operations', async () => {
    mocks.invokeFinite.mockResolvedValue({ accepted: true });
    await client.getProcessingStatus('p1');
    await client.retryIndexJob('job_1');
    await client.getChatProcessing(['trajectory_1', 'trajectory_2']);
    await client.processTrajectory('trajectory_1');
    await client.skipTrajectory('trajectory_1');

    expect(mocks.invokeFinite.mock.calls.slice(-5)).toEqual([
      ['memory_processing_status', { project_id: 'p1' }],
      ['memory_processing_retry', { job_id: 'job_1' }],
      ['memory_chat_processing', { trajectory_ids: ['trajectory_1', 'trajectory_2'] }],
      ['memory_trajectory_process', { trajectory_id: 'trajectory_1' }],
      ['memory_trajectory_skip', { trajectory_id: 'trajectory_1' }],
    ]);
  });
});
