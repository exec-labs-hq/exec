import type { TraceLogger } from './traceLogger.js';
import { VoxSession, type SessionHooks } from './voxSession.js';
import type { CoreRuntime } from '../sidecar/runtime.js';

export interface ThreadSessionInit {
  runtime: CoreRuntime;
  sessionId: string;
  cwd: string;
  title?: string;
  logger: TraceLogger;
  hooks?: SessionHooks;
}

/** A conversation-scoped VoxSession. Two chat tabs may share one worktree cwd,
 * but each gets an independent kernel/history/session id. */
export class ThreadSession extends VoxSession {
  readonly sessionId: string;
  readonly cwd: string;
  readonly title: string;

  constructor(init: ThreadSessionInit) {
    const config = { ...init.runtime.config, cwd: init.cwd };
    super(
      config,
      init.logger,
      init.hooks,
      init.runtime.memory,
      init.runtime.providers,
      init.sessionId,
    );
    this.sessionId = init.sessionId;
    this.cwd = init.cwd;
    this.title = init.title ?? 'Untitled';
  }
}
