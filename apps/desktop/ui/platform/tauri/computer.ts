import { listen, type UnlistenFn } from '@tauri-apps/api/event';

import { invokeFinite } from './client.js';
import { isBrowserPreview } from './runtime.js';
import { parseAgentToolCapacity, type AgentToolCapacity } from './agent-tool-capacity.js';

export type { AgentToolCapacity } from './agent-tool-capacity.js';

export interface ComputerActionPayload {
  type: 'move' | 'click' | 'type' | 'scroll' | 'key';
  x?: number;
  y?: number;
  text?: string;
  key?: string;
  button?: 'left' | 'right' | 'middle';
  targetApp?: string;
  agentName?: string;
  timestamp?: number;
}

export interface ComputerOpenPayload {
  targetApp?: string;
  agentName?: string;
  streamUrl?: string;
}

export interface ComputerTakenOverPayload {
  takenOver: boolean;
  targetApp?: string;
  controller?: string;
}

/** Aggregate, privacy-safe Computer Use capacity for the local Console. */
export function computerAgentCapacity(): Promise<AgentToolCapacity | null> {
  if (isBrowserPreview) return Promise.resolve(null);
  return invokeFinite<unknown>('computer_agent_capacity').then(parseAgentToolCapacity);
}

/** Listen for open requests when Computer Use starts. */
export function onComputerOpenRequest(
  handler: (payload: ComputerOpenPayload) => void,
): Promise<UnlistenFn> {
  if (isBrowserPreview) return Promise.resolve(() => {});
  return listen<ComputerOpenPayload>('computer://open-request', (event) => {
    handler(event.payload ?? {});
  });
}

/** Listen for real-time computer actions to drive the custom cursor overlay. */
export function onComputerAction(
  handler: (action: ComputerActionPayload) => void,
): Promise<UnlistenFn> {
  if (isBrowserPreview) return Promise.resolve(() => {});
  return listen<ComputerActionPayload>('computer://action', (event) => {
    handler(event.payload);
  });
}

/** Listen for takeover state transitions. */
export function onComputerTakenOver(
  handler: (payload: ComputerTakenOverPayload) => void,
): Promise<UnlistenFn> {
  if (isBrowserPreview) return Promise.resolve(() => {});
  return listen<ComputerTakenOverPayload>('computer://taken-over', (event) => {
    handler(event.payload ?? { takenOver: false });
  });
}

/** Inform the system that the user has taken over control. */
export function computerTakeOver(): Promise<void> {
  if (isBrowserPreview) return Promise.resolve();
  return invokeFinite('computer_take_over');
}

/** End the agent session: refuse further input and remove the agent display. */
export function computerClose(): Promise<void> {
  if (isBrowserPreview) return Promise.resolve();
  return invokeFinite('computer_close');
}

/** Return the application to the isolated virtual display sandbox. */
export function computerReturnToSandbox(): Promise<void> {
  if (isBrowserPreview) return Promise.resolve();
  return invokeFinite('computer_return_to_sandbox');
}
