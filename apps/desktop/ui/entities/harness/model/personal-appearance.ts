/**
 * Visual identity of a personal bot. Native stores only a preset ID; colours live in theme tokens
 * (`styles/bot-avatar.css`), so nothing here carries RGB, CSS or SVG.
 */
export const PERSONAL_APPEARANCE_IDS = [
  'teal', 'coral', 'violet', 'blue', 'amber', 'rose', 'slate', 'mint',
] as const;

export type PersonalAppearanceId = (typeof PERSONAL_APPEARANCE_IDS)[number];

/** What an unknown, missing or malformed value renders as: the neutral standard face. */
export const STANDARD_APPEARANCE_ID: PersonalAppearanceId = 'slate';

export const PERSONAL_APPEARANCE_LABELS: Readonly<Record<PersonalAppearanceId, string>> = {
  teal: 'Teal', coral: 'Coral', violet: 'Violet', blue: 'Blue',
  amber: 'Amber', rose: 'Rose', slate: 'Slate', mint: 'Mint',
};

export function isPersonalAppearanceId(value: unknown): value is PersonalAppearanceId {
  return typeof value === 'string' && (PERSONAL_APPEARANCE_IDS as readonly string[]).includes(value);
}

/** Reads must never throw: unknown values degrade to the standard face. */
export function resolveAppearanceId(value: unknown): PersonalAppearanceId {
  return isPersonalAppearanceId(value) ? value : STANDARD_APPEARANCE_ID;
}

/** The effective preset plus whether it still follows the native default for this conversation. */
export interface PersonalAppearance {
  preset: PersonalAppearanceId;
  isDefault: boolean;
}

/**
 * Normalizes an appearance as a summary or detail carries it: a bare preset ID, or an object with
 * `preset` and optional `isDefault`. Anything else is the standard face, which is not a user choice.
 */
export function readPersonalAppearance(value: unknown): PersonalAppearance {
  if (typeof value === 'string') return { preset: resolveAppearanceId(value), isDefault: false };
  if (value && typeof value === 'object') {
    const record = value as { preset?: unknown; isDefault?: unknown };
    return { preset: resolveAppearanceId(record.preset), isDefault: record.isDefault !== false };
  }
  return { preset: STANDARD_APPEARANCE_ID, isDefault: true };
}

/** A row's avatar preset, tolerant of summaries that predate appearance metadata. */
export function appearanceOf(source: { appearance?: unknown }): PersonalAppearanceId {
  return readPersonalAppearance(source.appearance).preset;
}

export interface PersonalIdentity {
  conversationId: string;
  title: string;
  description?: string;
  appearance: PersonalAppearance;
}

/** Omitted fields stay unchanged; `appearance: null` resets to the derived default. */
export interface PersonalIdentityPatch {
  title?: string;
  description?: string;
  appearance?: PersonalAppearanceId | null;
}

export type PersonalIdentityErrorCode = 'unavailable' | 'read_only' | 'invalid_input' | 'failed';

export type PersonalIdentityResult =
  | { ok: true; identity: PersonalIdentity }
  | { ok: false; code: PersonalIdentityErrorCode };

/** Typed port the native adapter fills; the editor never sees IPC. */
export interface PersonalIdentityPort {
  get(conversationId: string): Promise<PersonalIdentityResult>;
  update(conversationId: string, patch: PersonalIdentityPatch): Promise<PersonalIdentityResult>;
}
