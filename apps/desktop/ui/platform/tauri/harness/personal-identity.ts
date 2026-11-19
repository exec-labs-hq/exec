import type {
  PersonalIdentity,
  PersonalIdentityErrorCode,
  PersonalIdentityPatch,
  PersonalAppearanceId,
} from '../../../entities/harness/model/personal-appearance.js';
import { invokeFinite } from '../client.js';
import { isBrowserPreview } from '../runtime.js';

/** Canonical native projection, including the current engine of an offscreen bot. */
export interface PersonalBotIdentity extends PersonalIdentity {
  scopeId: string;
  harnessId: string;
  modelId: string | null;
}

export type PersonalBotIdentityResult =
  | { ok: true; identity: PersonalBotIdentity }
  | { ok: false; code: PersonalIdentityErrorCode; identity?: PersonalBotIdentity };

export interface PersonalDestinationPage {
  items: PersonalBotIdentity[];
  nextCursor: string | null;
}

export interface PersonalDestinationQuery {
  query?: string;
  cursor?: string | null;
  limit?: number;
  match?: 'exact' | 'prefix';
}

/** One saved bot, created without starting its coding agent or sending a message. */
export interface PersonalBotCreateRequest {
  source_thread_id: string;
  conversation_id: string;
  harness_id: string;
  model_id: string | null;
  title: string;
  description: string;
  appearance: PersonalAppearanceId;
}

const unavailable: PersonalBotIdentityResult = { ok: false, code: 'unavailable' };

export function harnessPersonalBotCreate(request: PersonalBotCreateRequest): Promise<PersonalBotIdentityResult> {
  return isBrowserPreview ? Promise.resolve(unavailable)
    : invokeFinite('harness_personal_bot_create', { ...request });
}

export function harnessPersonalIdentityGet(conversationId: string): Promise<PersonalBotIdentityResult> {
  return isBrowserPreview ? Promise.resolve(unavailable)
    : invokeFinite('harness_personal_identity_get', { conversation_id: conversationId });
}

export function harnessPersonalIdentityUpdate(
  conversationId: string, patch: PersonalIdentityPatch,
): Promise<PersonalBotIdentityResult> {
  return isBrowserPreview ? Promise.resolve(unavailable)
    : invokeFinite('harness_personal_identity_update', { conversation_id: conversationId, patch });
}

/** Replace an idle bot's execution engine while preserving its durable conversation and identity. */
export function harnessPersonalEngineUpdate(
  conversationId: string, selection: { harnessId: string; modelId: string | null },
): Promise<PersonalBotIdentityResult> {
  return isBrowserPreview ? Promise.resolve(unavailable)
    : invokeFinite('harness_personal_engine_update', {
      conversation_id: conversationId, harness_id: selection.harnessId, model_id: selection.modelId,
    });
}

export function harnessPersonalDestinationPage(query: PersonalDestinationQuery = {}): Promise<PersonalDestinationPage> {
  return isBrowserPreview ? Promise.resolve({ items: [], nextCursor: null })
    : invokeFinite('harness_personal_destination_page', { ...query });
}
