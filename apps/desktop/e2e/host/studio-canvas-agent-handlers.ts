import { randomUUID } from 'node:crypto';
import { buildSessionReadyResult } from './harness-task-handlers.js';
import type { PlaywrightTauriHost } from './tauri-host.js';

interface Session { projectId: string; threadId: string; runId: string; sent: boolean; closed: boolean; phase: string }

/** The same reserved run owns creation, tool edits, terminal turn and the UI's later run.end. */
export function registerStudioCanvasAgentHandlers(host: PlaywrightTauriHost): void {
  const sessions = new Map<string, Session>();
  const owned = (args: Record<string, unknown>) => {
    const sessionId = String(args.session_id), session = sessions.get(sessionId);
    if (!session || session.projectId !== args.project_id || session.threadId !== args.thread_id) {
      throw new Error('Canvas session does not belong to this project.');
    }
    return { sessionId, session };
  };
  const create = async (args: Record<string, unknown>) => {
    const projectId = String(args.project_id), threadId = String(args.thread_id);
    if (!host.studio.projectsById.has(projectId) || sessions.size >= 128) throw new Error('Canvas session unavailable.');
    const runId = `crun_${randomUUID()}`, sessionId = `csess_${randomUUID()}`;
    const session: Session = { projectId, threadId, runId, sent: false, closed: false, phase: 'starting' };
    sessions.set(sessionId, session);
    try { await host.studio.call('run.begin', { projectId, runId, actor: `agent:${runId}` }); }
    catch (error) { sessions.delete(sessionId); throw error; }
    session.phase = 'running';
    return { runId, ready: buildSessionReadyResult(sessionId, threadId, String(args.harness_id ?? 'codex'), (args.model_id ?? 'gpt-5.2-codex') as string | null) };
  };
  const run = (args: Record<string, unknown>) => {
    const session = [...sessions.values()].find((item) => item.runId === args.run_id && item.projectId === args.project_id);
    if (!session) throw new Error('This Canvas run is unavailable.');
    return session;
  };
  host.registerHandler('studio_run_begin', async (args) => { run(args); throw new Error('This Canvas run already started.'); });
  host.registerHandler('studio_run_end', async (args) => {
    const session = run(args);
    if (session.phase !== 'running' || !['completed', 'failed', 'stopped'].includes(String(args.outcome))) throw new Error('This Canvas run cannot end again.');
    const result = await host.studio.call('run.end', { projectId: session.projectId, runId: session.runId, outcome: args.outcome });
    session.phase = String(args.outcome); return result;
  });
  host.registerHandler('studio_run_undo', async (args) => {
    const session = run(args);
    if (!['completed', 'failed', 'stopped'].includes(session.phase)) throw new Error('This Canvas run cannot be undone now.');
    const result = await host.studio.call('run.undo', { projectId: session.projectId, runId: session.runId });
    session.phase = 'undone'; return result;
  });
  const send = async (args: Record<string, unknown>) => {
    const { sessionId, session } = owned(args);
    if (session.sent || session.closed) throw new Error('Canvas session already settled.');
    session.sent = true;
    await host.studio.call('tool.call', { projectId: session.projectId, tool: 'create_canvas_frame',
      args: { name: 'Agent Hero Section', x: 40, y: 40, width: 480, height: 320 }, actor: `agent:${session.runId}`, runId: session.runId });
    const emit = (status: 'started' | 'completed', sequence: number) => host.emit('harness:event', {
      eventId: `${sessionId}:${sequence}`, sessionId, bindingGeneration: 1, execTurnId: session.runId,
      sequence, at: host.state.nowMs, event: { kind: 'turn', nativeTurnId: session.runId, status },
    });
    host.scheduleTask(10, () => session.closed ? Promise.resolve() : emit('started', 1));
    host.scheduleTask(30, () => session.closed ? Promise.resolve() : emit('completed', 2));
    return { op: 'acknowledged', sessionId };
  };
  const close = async (args: Record<string, unknown>) => {
    const { sessionId, session } = owned(args); session.closed = true;
    return { op: 'acknowledged', sessionId };
  };
  const respond = async (args: Record<string, unknown>) => ({ op: 'acknowledged', sessionId: owned(args).sessionId });
  for (const name of ['canvas_harness_session_create', 'studio_canvas_harness_create']) host.registerHandler(name, create);
  for (const name of ['canvas_harness_session_send', 'studio_canvas_harness_send']) host.registerHandler(name, send);
  for (const name of ['canvas_harness_session_respond', 'studio_canvas_harness_respond']) host.registerHandler(name, respond);
  for (const name of ['canvas_harness_session_close', 'studio_canvas_harness_close']) host.registerHandler(name, close);
}
