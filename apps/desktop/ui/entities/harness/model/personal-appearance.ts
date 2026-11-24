/**
 * Visual identity of a personal bot. Native stores only a preset ID; colors live in theme tokens
 * (`styles/bot-avatar.css`) and outlines in `components/bot-shapes.ts`, so nothing here carries RGB,
 * CSS or SVG.
 *
 * A preset is a shell shape plus a color, stored as `<shape>-<color>`. The eight single-word IDs
 * written before shapes and colors were chosen independently stay valid and keep their look.
 * These lists are mirrored by `valid_preset` in the native `store/tasks/appearance.rs`.
 */
export const BOT_SHAPE_IDS = [
  'octagon', 'wedge', 'hex', 'kite', 'notch', 'pennant', 'flag', 'gem', 'pill',
  'dome', 'ears', 'tab', 'shield', 'arch', 'squircle', 'scoop', 'trapezoid', 'snip',
] as const;
export const BOT_COLOR_IDS = [
  'coral', 'amber', 'mint', 'teal', 'sky', 'blue', 'violet', 'rose', 'plum', 'brown', 'slate', 'graphite',
] as const;

export type BotShapeId = (typeof BOT_SHAPE_IDS)[number];
export type BotColorId = (typeof BOT_COLOR_IDS)[number];

/** Presets from before shape and color were separate choices. */
export const LEGACY_APPEARANCE_IDS = [
  'teal', 'coral', 'violet', 'blue', 'amber', 'rose', 'slate', 'mint',
] as const;
type LegacyAppearanceId = (typeof LEGACY_APPEARANCE_IDS)[number];

export type PersonalAppearanceId = LegacyAppearanceId | `${BotShapeId}-${BotColorId}`;

/** What an unknown, missing or malformed value renders as: the neutral standard face. */
export const STANDARD_APPEARANCE_ID: PersonalAppearanceId = 'slate';

export const BOT_COLOR_LABELS: Readonly<Record<BotColorId, string>> = {
  coral: 'Coral', amber: 'Amber', mint: 'Mint', teal: 'Teal', sky: 'Sky', blue: 'Blue',
  violet: 'Violet', rose: 'Rose', plum: 'Plum', brown: 'Brown', slate: 'Slate', graphite: 'Graphite',
};

export const BOT_SHAPE_LABELS: Readonly<Record<BotShapeId, string>> = {
  octagon: 'Octagon', wedge: 'Wedge', hex: 'Hexagon', kite: 'Kite', notch: 'Notch', pennant: 'Pennant',
  flag: 'Flag', gem: 'Gem', pill: 'Pill', dome: 'Dome', ears: 'Ears', tab: 'Tab', shield: 'Shield',
  arch: 'Arch', squircle: 'Squircle', scoop: 'Scoop', trapezoid: 'Trapezoid', snip: 'Snip',
};

const LEGACY_LOOKS: Readonly<Record<LegacyAppearanceId, { shape: BotShapeId; color: BotColorId }>> = {
  teal: { shape: 'octagon', color: 'teal' },
  coral: { shape: 'wedge', color: 'coral' },
  violet: { shape: 'hex', color: 'violet' },
  blue: { shape: 'kite', color: 'blue' },
  amber: { shape: 'notch', color: 'amber' },
  rose: { shape: 'pennant', color: 'rose' },
  slate: { shape: 'flag', color: 'slate' },
  mint: { shape: 'gem', color: 'mint' },
};

export function isPersonalAppearanceId(value: unknown): value is PersonalAppearanceId {
  if (typeof value !== 'string') return false;
  if (Object.hasOwn(LEGACY_LOOKS, value)) return true;
  const [shape, color, ...rest] = value.split('-');
  return rest.length === 0 && (BOT_SHAPE_IDS as readonly string[]).includes(shape ?? '')
    && (BOT_COLOR_IDS as readonly string[]).includes(color ?? '');
}

/** Reads must never throw: unknown values degrade to the standard face. */
export function resolveAppearanceId(value: unknown): PersonalAppearanceId {
  return isPersonalAppearanceId(value) ? value : STANDARD_APPEARANCE_ID;
}

export function composeAppearanceId(shape: BotShapeId, color: BotColorId): PersonalAppearanceId {
  return `${shape}-${color}`;
}

/** The shell shape and color a preset draws, for legacy and composed IDs alike. */
export function appearanceLook(preset: PersonalAppearanceId): { shape: BotShapeId; color: BotColorId } {
  const valid = resolveAppearanceId(preset);
  if (Object.hasOwn(LEGACY_LOOKS, valid)) return LEGACY_LOOKS[valid as LegacyAppearanceId];
  const [shape, color] = valid.split('-') as [BotShapeId, BotColorId];
  return { shape, color };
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
