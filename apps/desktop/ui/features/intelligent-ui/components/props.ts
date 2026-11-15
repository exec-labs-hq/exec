import type { UiValue } from '../model/types.js';
import { display } from '../model/values.js';

export type Props = Readonly<Record<string, UiValue>>;

export const text = (value: UiValue | undefined): string => display(value);
export const numberOr = (value: UiValue | undefined, fallback: number): number => (typeof value === 'number' && Number.isFinite(value) ? value : fallback);
export const oneOf = <T extends string>(value: UiValue | undefined, allowed: readonly T[], fallback: T): T => (
  allowed.find((candidate) => candidate === value) ?? fallback
);

export type Tone = 'default' | 'muted' | 'accent' | 'success' | 'warning' | 'danger';
export const TONES: readonly Tone[] = ['default', 'muted', 'accent', 'success', 'warning', 'danger'];

/** Foreground colour per tone. Every value is a design token. */
export const TONE_TEXT: Record<Tone, string> = {
  default: 'text-foreground',
  muted: 'text-muted-foreground',
  accent: 'text-primary',
  success: 'text-success',
  warning: 'text-warning',
  danger: 'text-destructive',
};

export const tone = (value: UiValue | undefined): Tone => oneOf(value, TONES, 'default');

/** Gap steps 0 to 6 on the spacing scale. Written out so the class names stay visible to the build. */
const GAPS = ['gap-0', 'gap-1', 'gap-2', 'gap-3', 'gap-4', 'gap-6', 'gap-8'] as const;
export const gapClass = (value: UiValue | undefined, fallback: number): string => (
  GAPS[Math.min(GAPS.length - 1, Math.max(0, Math.round(numberOr(value, fallback))))] ?? GAPS[2]
);
