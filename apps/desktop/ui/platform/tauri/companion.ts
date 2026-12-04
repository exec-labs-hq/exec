import { listen, type UnlistenFn } from '@tauri-apps/api/event';

import type { PersonalAppearanceId } from '../../entities/harness/model/personal-appearance.js';
import { invokeFinite } from './client.js';
import { isBrowserPreview } from './runtime.js';

/** One place spoken work can go. The id is the Console's own and opaque to the pill. */
export interface CompanionChoice {
  id: string;
  name: string;
}

/** Destination-only presentation; agent/model lists retain their independent limits. */
export interface CompanionDestination extends CompanionChoice {
  kind?: 'bot' | 'project';
  appearance?: PersonalAppearanceId;
}

/** One rung of a model's effort ladder, weakest first. The id is the agent's own. */
export interface CompanionEffort {
  id: string;
  name: string;
}

/** One model of the current agent. The id is the agent's own. */
export interface CompanionModel {
  id: string;
  name: string;
  /** The agent's recommended model. Absent when it is not. */
  isDefault?: boolean;
  /** Absent when the model has no effort dial. */
  efforts?: CompanionEffort[];
}

/** What a pick on the pill is a pick of. Mirrors `companion::ChoiceKind`. */
export type CompanionChoiceKind = 'place' | 'agent' | 'model' | 'effort';

/** Which side of the pill its menu opens on. Chosen by the shell, which knows the screen. */
export type MenuSide = 'above' | 'below';

/** The native desktop anchor. It belongs to the shell, independently of call state. */
export type CompanionCorner = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';

/** Ordered native tracking feedback; an old end must never clear a newer drag. */
export interface CompanionDragFeedback { revision: number; dragging: boolean }

export function companionDragFeedback(): Promise<CompanionDragFeedback> {
  if (isBrowserPreview) return Promise.resolve({ revision: 0, dragging: false });
  return invokeFinite('companion_drag_feedback');
}

export function onCompanionDragFeedback(handler: (state: CompanionDragFeedback) => void): Promise<UnlistenFn> {
  if (isBrowserPreview) return Promise.resolve(() => {});
  return listen<CompanionDragFeedback>('companion://drag', (event) => handler(event.payload));
}

export function companionCorner(): Promise<CompanionCorner> {
  if (isBrowserPreview) return Promise.resolve('bottom-right');
  return invokeFinite('companion_corner');
}

/** Start a native drag whose release attaches the tab or call controls to a desktop corner. */
export function companionDrag(): Promise<void> {
  if (isBrowserPreview) return Promise.resolve();
  return invokeFinite('companion_drag');
}

export function onCompanionCorner(handler: (corner: CompanionCorner) => void): Promise<UnlistenFn> {
  if (isBrowserPreview) return Promise.resolve(() => {});
  return listen<CompanionCorner>('companion://corner', (event) => handler(event.payload));
}

/** What the floating call pill shows. Mirrors `companion::CompanionState`, the only validator. */
export interface CompanionState {
  sessionState: string;
  muted: boolean;
  /** `Tasks`, or `project - agent`. */
  destination: string;
  /** Ending the call failed while it is still live. Absent when false. */
  endFailed?: boolean;
  /** Plain text explaining a failed call or summon when `sessionState === 'error'`. */
  callError?: string;
  /** Why the call failed, when the pill must treat it differently from a generic failure. */
  callErrorKind?: 'voice_not_configured' | 'dictation_settings_syncing';
  /** The current conversation's agent/model is being changed; retain its last known identity. */
  configurationPending?: boolean;
  /** Control-free switch failure detail, at most 240 Unicode code points. */
  configurationError?: string;
  /** The resolved coding agent and model. Absent when none is known; never a guessed default. */
  agent?: { harnessId: string; harnessName: string; modelId?: string; modelName?: string };
  /** Present while a lesson is being taught. */
  lesson?: { step: number; total: number };
  /** At most sixteen recent bots and thirty-one projects. */
  choices?: CompanionDestination[];
  /** The id in `choices` that work goes to now. */
  selected?: string;
  /** The coding agents the person may pick from the pill, at most 32. `agent` is the current one. */
  agents?: CompanionChoice[];
  /** The current agent's models the person may pick from the pill, at most 96. Absent means none is offered. */
  models?: CompanionModel[];
  /** The id in `models` that does the work now. */
  model?: string;
  /** The effort in use: one of the current model's. */
  effort?: string;
}

/** A control used on the floating pill. Mirrors `companion::CompanionAction`. */
export type CompanionAction = 'mute' | 'unmute' | 'end' | 'open_console' | 'open_bots' | 'stop_lesson' | 'start_voice' | 'retry_voice' | 'dismiss_error' | 'hold_error' | 'release_error';

/** Console only. Show the floating pill with this state, or hide it with `null`. */
export function companionSync(state: CompanionState | null, launcher = false): Promise<void> {
  if (isBrowserPreview) return Promise.resolve();
  return invokeFinite('companion_sync', { state, ...(launcher ? { launcher } : {}) });
}

/** Pill only. The state to draw right now. */
export function companionState(): Promise<CompanionState | null> {
  if (isBrowserPreview) return Promise.resolve(null);
  return invokeFinite('companion_state');
}

/** Use a pill control. The Console may also bring its window forward. */
export function companionAct(action: CompanionAction): Promise<void> {
  if (isBrowserPreview) return Promise.resolve();
  return invokeFinite('companion_action', { action });
}

/** Pill only. Pick a place, agent, model or effort from the lists the Console sent. */
export function companionChoose(kind: CompanionChoiceKind, id: string): Promise<void> {
  if (isBrowserPreview) return Promise.resolve();
  return invokeFinite('companion_choose', { kind, id });
}

/** Pill only. Which side a menu of `extra` points would open on. Changes nothing. */
export function companionMenuSide(extra: number): Promise<MenuSide> {
  if (isBrowserPreview) return Promise.resolve('below');
  return invokeFinite('companion_menu_side', { extra });
}

/** Pill only. Make room for a menu (`extra` points; 0 closes it). Resolves to the side it opens on. */
export function companionMenu(extra: number): Promise<MenuSide> {
  if (isBrowserPreview) return Promise.resolve('below');
  return invokeFinite('companion_menu', { extra });
}

/** Pill only. Fires when the Console changes what the pill shows (`null` when it hides). */
export function onCompanionState(handler: (state: CompanionState | null) => void): Promise<UnlistenFn> {
  if (isBrowserPreview) return Promise.resolve(() => {});
  return listen<CompanionState | null>('companion://state', (event) => handler(event.payload));
}

/** Console only. Fires when a control on the floating pill is used. */
export function onCompanionAction(handler: (action: CompanionAction) => void): Promise<UnlistenFn> {
  if (isBrowserPreview) return Promise.resolve(() => {});
  return listen<CompanionAction>('companion://action', (event) => handler(event.payload));
}

/** Pill only. Fires when the person clicked outside the pill while a menu was open. */
export function onCompanionDismiss(handler: () => void): Promise<UnlistenFn> {
  if (isBrowserPreview) return Promise.resolve(() => {});
  return listen('companion://dismiss', () => handler());
}

/** A pick made on the floating pill. */
export interface CompanionPick {
  kind: CompanionChoiceKind;
  id: string;
}

/** Console only. Fires with what was picked on the floating pill. */
export function onCompanionChoose(handler: (pick: CompanionPick) => void): Promise<UnlistenFn> {
  if (isBrowserPreview) return Promise.resolve(() => {});
  return listen<CompanionPick>('companion://choose', (event) => handler(event.payload));
}
