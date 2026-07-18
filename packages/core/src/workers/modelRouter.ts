/**
 * Worker model routing contracts.
 *
 * Future worker pools need pluggable models per role without hard-coding one
 * provider into task execution. This file owns role -> provider/model/tool
 * policy selection. Data flow: Live Host/delegation planner -> ModelRouter ->
 * WorkerSpec -> worker runner/kernel factory.
 */

import type { BrainKind, VoxConfig } from '../config.js';

/** High-level worker responsibility used for model/tool selection. */
export type WorkerRole =
  | 'planner'
  | 'researcher'
  | 'coder'
  | 'reviewer'
  | 'verifier'
  | 'summarizer';

/** What tool surface a worker may use. */
export type WorkerToolPolicy = 'read_only' | 'write' | 'verify' | 'no_tools';

/** Worktree mode a worker should use once workspace isolation lands. */
export type WorkerWorkspaceMode = 'session_worktree' | 'temporary_worktree';

/** One concrete model assignment for a worker role. */
export interface WorkerModelAssignment {
  provider: BrainKind;
  model: string;
  reasoningEffort?: 'low' | 'medium' | 'high';
}

/** Worker launch contract consumed by future pool runners. */
export interface WorkerSpec {
  id: string;
  taskId: string;
  role: WorkerRole;
  model: WorkerModelAssignment;
  toolPolicy: WorkerToolPolicy;
  resources: ResourceRequest[];
  workspaceMode: WorkerWorkspaceMode;
}

/** Resource access requested before a worker starts. */
export interface ResourceRequest {
  kind: 'workspace' | 'path' | 'command' | 'memory';
  id: string;
  mode: 'read' | 'write' | 'exclusive';
}

export interface WorkerModelRoute {
  role: WorkerRole;
  model: WorkerModelAssignment;
  toolPolicy: WorkerToolPolicy;
  workspaceMode: WorkerWorkspaceMode;
}

export interface WorkerModelRouteInput {
  role: WorkerRole;
  preferredModel?: string;
  preferredProvider?: BrainKind;
  toolPolicy?: WorkerToolPolicy;
  workspaceMode?: WorkerWorkspaceMode;
}

export type WorkerRoleModelOverrides = Partial<Record<WorkerRole, Partial<WorkerModelRoute>>>;

/** Deterministic role router with per-role overrides. */
export class WorkerModelRouter {
  constructor(
    private readonly defaults: WorkerModelAssignment,
    private readonly overrides: WorkerRoleModelOverrides = {},
  ) {}

  /** Resolve the model/tool/workspace policy for one worker role. */
  resolve(input: WorkerModelRouteInput): WorkerModelRoute {
    const roleDefault = defaultRouteFor(input.role, this.defaults);
    const override = this.overrides[input.role];
    const preferredModel = input.preferredModel ?? override?.model?.model;
    const preferredProvider =
      input.preferredProvider ?? override?.model?.provider ?? inferProvider(preferredModel);
    const model: WorkerModelAssignment = {
      provider: preferredProvider ?? roleDefault.model.provider,
      model: preferredModel ?? roleDefault.model.model,
      reasoningEffort:
        override?.model?.reasoningEffort ?? roleDefault.model.reasoningEffort,
    };

    return {
      role: input.role,
      model,
      toolPolicy: input.toolPolicy ?? override?.toolPolicy ?? roleDefault.toolPolicy,
      workspaceMode: input.workspaceMode ?? override?.workspaceMode ?? roleDefault.workspaceMode,
    };
  }

  /** Build a future worker launch spec with a stable model assignment. */
  spec(input: WorkerModelRouteInput & { id: string; taskId: string; resources?: ResourceRequest[] }): WorkerSpec {
    const route = this.resolve(input);
    return {
      id: input.id,
      taskId: input.taskId,
      role: route.role,
      model: route.model,
      toolPolicy: route.toolPolicy,
      workspaceMode: route.workspaceMode,
      resources: input.resources ?? [],
    };
  }
}

/** Default router for the current single-brain config. */
export function createDefaultWorkerModelRouter(
  config: VoxConfig,
  overrides: WorkerRoleModelOverrides = {},
): WorkerModelRouter {
  return new WorkerModelRouter(
    {
      provider: config.brain,
      model: config.brainModel,
      reasoningEffort: 'medium',
    },
    overrides,
  );
}

function defaultRouteFor(role: WorkerRole, model: WorkerModelAssignment): WorkerModelRoute {
  switch (role) {
    case 'planner':
      return { role, model: { ...model, reasoningEffort: 'high' }, toolPolicy: 'read_only', workspaceMode: 'session_worktree' };
    case 'researcher':
      return { role, model, toolPolicy: 'read_only', workspaceMode: 'session_worktree' };
    case 'coder':
      return { role, model: { ...model, reasoningEffort: 'high' }, toolPolicy: 'write', workspaceMode: 'temporary_worktree' };
    case 'reviewer':
      return { role, model, toolPolicy: 'read_only', workspaceMode: 'session_worktree' };
    case 'verifier':
      return { role, model: { ...model, reasoningEffort: 'low' }, toolPolicy: 'verify', workspaceMode: 'session_worktree' };
    case 'summarizer':
      return { role, model: { ...model, reasoningEffort: 'low' }, toolPolicy: 'no_tools', workspaceMode: 'session_worktree' };
  }
}

function inferProvider(model: string | undefined): BrainKind | undefined {
  if (!model) return undefined;
  if (/^claude/i.test(model)) return 'anthropic';
  if (/^(gpt|o\d)/i.test(model)) return 'openai';
  return undefined;
}
