import type { MotionScene } from '../model/scene.js';
import type { ParamDef, ParamValue } from '../model/types.js';
import type { MotionFinding } from '../motion/types.js';

export const BLOCK_FAMILIES = [
  'title',
  'lower-third',
  'data',
  'brand',
  'ui',
  'transition',
  'background',
  'overlay',
] as const;

export type BlockFamily = (typeof BLOCK_FAMILIES)[number];

export type BlockAspect = '16:9' | '9:16' | '1:1' | 'any';
export type BlockScope = 'full' | 'overlay';
export type BlockOrigin = 'exec' | `hyperframes:${string}`;
export type BlockLicense = 'original' | 'Apache-2.0';

export const MAX_LIST_BLOCKS_LIMIT = 50;
export const MAX_BLOCK_HTML_BYTES = 40 * 1024;

export interface BlockMeta {
  id: string;
  name: string;
  family: BlockFamily;
  blurb: string;
  defaultMs: number;
  minMs: number;
  maxMs: number;
  aspects: BlockAspect[];
  scope: BlockScope;
  params: ParamDef[];
  assets: string[];
  origin: BlockOrigin;
  license: BlockLicense;
  previewPending: boolean;
}

export interface ListBlocksFilter {
  readonly family?: string;
  readonly query?: string;
  readonly limit?: number;
}

export interface BlockBrandFont {
  readonly family: string;
  readonly hash?: string;
  readonly ext?: string;
}

export interface BlockBrand {
  readonly colors?: Readonly<Record<string, string>>;
  readonly fonts?: readonly (BlockBrandFont | string)[];
  readonly fontFamily?: string;
}

export interface InstantiateContext {
  readonly width?: number;
  readonly height?: number;
  readonly brand?: BlockBrand;
  readonly frameHtml?: string;
}

export interface InstantiateOptions extends InstantiateContext {
  readonly params?: Readonly<Record<string, ParamValue>>;
}

export interface InstantiatedBlock {
  html: string;
  scene?: MotionScene;
  paramDefs: ParamDef[];
  params: Record<string, ParamValue>;
}

export interface BlockDefinition {
  readonly meta: BlockMeta;
  readonly html: string;
}

export const UI_DEMO_ACTIONS = ['move', 'click', 'type', 'scroll', 'zoom', 'highlight'] as const;
export type UiDemoAction = (typeof UI_DEMO_ACTIONS)[number];

export type UiDemoTarget =
  | { name: string }
  | { selector: string }
  | { x: number; y: number };

export type UiDemoStep =
  | { t: number; do: 'move'; to: UiDemoTarget; dur?: number }
  | { t: number; do: 'click'; on: UiDemoTarget }
  | { t: number; do: 'type'; into: UiDemoTarget; text: string; cps?: number }
  | { t: number; do: 'scroll'; by: number; dur?: number }
  | { t: number; do: 'zoom'; to: UiDemoTarget | null; scale: number; dur?: number }
  | { t: number; do: 'highlight'; on: UiDemoTarget; label?: string; dur?: number };

export interface ValidateUiDemoStepsOptions {
  readonly availableNames?: readonly string[];
  readonly durationSec?: number;
}

export interface UiDemoStepsValidation {
  ok: boolean;
  steps: UiDemoStep[];
  problems: MotionFinding[];
  findings: MotionFinding[];
}
