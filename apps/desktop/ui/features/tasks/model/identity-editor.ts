import {
  appearanceLook,
  type PersonalAppearanceId,
  type PersonalIdentity,
  type PersonalIdentityErrorCode,
  type PersonalIdentityPatch,
} from '../../../entities/harness/model/personal-appearance.js';

export const BOT_NAME_MAX = 48;
export const BOT_DESCRIPTION_MAX = 4_000;
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const bytes = new TextEncoder();
const hasControl = (value: string, allowWhitespace = false): boolean => [...value].some(character => {
  const code = character.charCodeAt(0);
  const control = code < 32 || (code >= 127 && code <= 159);
  return control && !(allowWhitespace && (character === '\n' || character === '\r' || character === '\t'));
});

/** The appearance choice in the editor: a preset, or the derived default. */
export type AppearanceDraft = PersonalAppearanceId | 'default';

export interface IdentityDraft {
  title: string;
  description: string;
  appearance: AppearanceDraft;
}

export function draftFrom(identity: PersonalIdentity): IdentityDraft {
  return { title: identity.title, description: identity.description ?? '',
    appearance: identity.appearance.isDefault ? 'default' : identity.appearance.preset };
}

export function titleProblem(title: string): string | null {
  const trimmed = title.trim();
  if (trimmed.length === 0) return 'Give your bot a name.';
  if (hasControl(trimmed)) return 'Use a name without control characters.';
  if (bytes.encode(trimmed).byteLength > 1_024) return 'Choose a shorter bot name.';
  return [...graphemes.segment(trimmed)].length > BOT_NAME_MAX ? `Use ${BOT_NAME_MAX} characters or fewer.` : null;
}

export function descriptionProblem(description: string): string | null {
  const trimmed = description.trim();
  if (hasControl(trimmed, true)) return 'Use plain text without control characters.';
  return [...trimmed].length > BOT_DESCRIPTION_MAX || bytes.encode(trimmed).byteLength > 16_000
    ? `Use ${BOT_DESCRIPTION_MAX.toLocaleString()} characters or fewer.` : null;
}

/**
 * Only changed fields are sent, so a save of an untouched name never marks the title as user-chosen
 * again, and an appearance-only edit leaves the name alone. Null means nothing to save.
 */
export function buildPatch(identity: PersonalIdentity, draft: IdentityDraft): PersonalIdentityPatch | null {
  const patch: PersonalIdentityPatch = {};
  const title = draft.title.trim();
  if (title !== identity.title) patch.title = title;
  const description = (draft.description ?? '').trim();
  if (description !== (identity.description ?? '')) patch.description = description;
  const current: AppearanceDraft = identity.appearance.isDefault ? 'default' : identity.appearance.preset;
  const sameLook = draft.appearance !== 'default' && current !== 'default'
    && appearanceLook(draft.appearance).shape === appearanceLook(current).shape
    && appearanceLook(draft.appearance).color === appearanceLook(current).color;
  if (draft.appearance !== current && !sameLook) patch.appearance = draft.appearance === 'default' ? null : draft.appearance;
  return Object.keys(patch).length === 0 ? null : patch;
}

/** Native owns the derived preset. A reset of a custom choice uses an explicit neutral preview. */
export function previewPreset(identity: PersonalIdentity, draft: IdentityDraft): PersonalAppearanceId {
  return draft.appearance === 'default'
    ? identity.appearance.isDefault ? identity.appearance.preset : 'slate'
    : draft.appearance;
}

export function identityErrorCopy(code: PersonalIdentityErrorCode): string {
  switch (code) {
    case 'read_only': return 'This bot is archived. Restore it to edit its details.';
    case 'unavailable': return 'This bot is no longer available.';
    case 'invalid_input': return 'These bot details cannot be saved. Check them and try again.';
    default: return "Couldn't save your changes. Try again.";
  }
}
