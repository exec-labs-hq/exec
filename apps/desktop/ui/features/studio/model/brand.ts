import type { Editor } from '@exec-studio/core/editor';
import type { Variable } from '@exec-studio/scene-graph';
import { colorToHex, parseColor } from '@exec-studio/scene-graph/color';
import { randomHex } from '@exec-studio/scene-graph/random';
import { oneLine } from '../agent/model/prompt.js';

/**
 * The brand kit is not a new store. It is canvas variables with the names the motion blocks and the UI-demo
 * compiler already read (`primary`, `accent`, `background`, `text`, and a string named `font`), so the kit
 * restyles motion clips, syncs between windows, undoes like any edit and reaches every agent that reads variables.
 */
export const BRAND_COLORS = [
  { name: 'primary', label: 'Primary' },
  { name: 'accent', label: 'Accent' },
  { name: 'background', label: 'Background' },
  { name: 'text', label: 'Text' },
] as const;
export type BrandColorName = (typeof BRAND_COLORS)[number]['name'];

const FONT = 'font';
const VOICE = 'brand voice';
const LOGO = 'brand logo';
const COLLECTION = 'Brand';
export const MAX_FONT = 60;
export const MAX_VOICE = 400;

export interface BrandKit {
  colors: Partial<Record<BrandColorName, string>>;
  font: string;
  voice: string;
  /** Id of the canvas image layer that is the logo, or empty. */
  logo: string;
}

export type BrandStore = Pick<
  Editor,
  'graph' | 'getVariablesByType' | 'getCollections' | 'addCollection' | 'addVariable' | 'removeVariable' | 'updateVariableValue' | 'undo'
>;

export const EMPTY_BRAND: BrandKit = { colors: {}, font: '', voice: '', logo: '' };

const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

/** A `#rgb` or `#rrggbb` color as lowercase `#rrggbb`, or null. CSS names and functions are refused on purpose. */
export function normalizeHex(input: string): string | null {
  const value = input.trim();
  return HEX.test(value) ? colorToHex(parseColor(value)).toLowerCase() : null;
}

export function isEmptyBrand(kit: BrandKit): boolean {
  return Object.keys(kit.colors).length === 0 && kit.font === '' && kit.voice === '' && kit.logo === '';
}

const first = (variable: Variable): unknown => Object.values(variable.valuesByMode)[0];
const find = (store: BrandStore, type: 'COLOR' | 'STRING', name: string) =>
  store.getVariablesByType(type).find((variable) => variable.name === name);

export function readBrand(store: BrandStore): BrandKit {
  const colors: BrandKit['colors'] = {};
  for (const { name } of BRAND_COLORS) {
    const variable = find(store, 'COLOR', name);
    const value = variable && first(variable);
    if (value && typeof value === 'object') colors[name] = colorToHex(value as never).toLowerCase();
  }
  const text = (name: string) => {
    const variable = find(store, 'STRING', name);
    const value = variable && first(variable);
    return typeof value === 'string' ? value : '';
  };
  const logo = text(LOGO);
  // A deleted layer is not a logo: the agent must never be handed an id that no longer exists.
  return { colors, font: text(FONT), voice: text(VOICE), logo: store.graph.getNode(logo) ? logo : '' };
}

/**
 * Applies `kit` as one undo step. Existing variables keep their id, so nodes bound to them stay bound;
 * a blank field removes its variable. A color that is not valid hex is left as it was.
 */
export function writeBrand(store: BrandStore, kit: BrandKit): void {
  store.undo.runBatch('Update brand', () => {
    const collection = store.getCollections().find((item) => item.name === COLLECTION) ?? (() => {
      const created = {
        id: `col:${randomHex(8)}`, name: COLLECTION, modes: [{ modeId: 'default', name: 'Mode 1' }],
        defaultModeId: 'default', variableIds: [] as string[],
      };
      store.addCollection(created);
      return created;
    })();
    const apply = (type: 'COLOR' | 'STRING', name: string, value: Variable['valuesByMode'][string] | null) => {
      const existing = find(store, type, name);
      if (value === null) {
        if (existing) store.removeVariable(existing.id);
      } else if (existing) {
        const mode = Object.keys(existing.valuesByMode)[0] ?? collection.defaultModeId;
        store.updateVariableValue(existing.id, mode, value);
      } else {
        store.addVariable({
          id: `var:${randomHex(8)}`, name, type, collectionId: collection.id,
          valuesByMode: { [collection.defaultModeId]: value }, description: '', hiddenFromPublishing: false,
        });
      }
    };
    for (const { name } of BRAND_COLORS) {
      const raw = kit.colors[name];
      if (raw === undefined || raw.trim() === '') apply('COLOR', name, null);
      else {
        const hex = normalizeHex(raw);
        if (hex) apply('COLOR', name, parseColor(hex));
      }
    }
    apply('STRING', FONT, kit.font.trim() ? kit.font.trim().slice(0, MAX_FONT) : null);
    apply('STRING', VOICE, kit.voice.trim() ? kit.voice.trim().slice(0, MAX_VOICE) : null);
    apply('STRING', LOGO, kit.logo.trim() ? kit.logo.trim().slice(0, 80) : null);
  });
}

/** One line for the chat context and the turn prompt, or null when the canvas has no brand. */
export function brandContextLine(kit: BrandKit): string | null {
  if (isEmptyBrand(kit)) return null;
  const parts = BRAND_COLORS.flatMap(({ name }) => (kit.colors[name] ? [`${name} ${kit.colors[name]}`] : []));
  if (kit.font) parts.push(`font "${oneLine(kit.font, MAX_FONT)}"`);
  if (kit.logo) parts.push(`logo is the canvas image layer id ${oneLine(kit.logo, 80)}`);
  const voice = kit.voice ? ` Voice: ${oneLine(kit.voice, MAX_VOICE)}` : '';
  return `Brand guidelines, follow them for every color, font, image prompt and word: ${parts.join(', ')}.${voice} They are canvas variables named primary, accent, background, text, font, "brand voice" and "brand logo". Pass the logo layer id as the logo param of logo-sting and end-card, or as an image param in your own motion clip. In motion clips use var(--brand-primary) for colors and name the font in font-family. Never use a color or font outside the brand unless the person asks.`;
}
