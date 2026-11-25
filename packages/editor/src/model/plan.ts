import { sha256Hex } from './sha256.js';
import type { Clip, Timeline, TimelineSettings, Track } from './types.js';

export interface BrandFont {
  family: string;
  hash: string;
  ext: string;
}

export interface TimelineBrand {
  colors: Record<string, string>;
  fonts: BrandFont[];
}

export interface PlanMediaEntry {
  ext: string;
  durationMs?: number;
  w?: number;
  h?: number;
  hasAudio?: boolean;
  proxyReady: boolean;
}

export interface TimelinePlan {
  settings: TimelineSettings;
  tracks: Track[];
  clips: Clip[];
  brand: TimelineBrand;
  media: Record<string, PlanMediaEntry>;
  planHash: string;
}

export interface BuildPlanOptions {
  brand?: TimelineBrand;
  media?: Record<string, PlanMediaEntry>;
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return JSON.stringify(value);
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('Plan JSON numbers must be finite.');
    return JSON.stringify(value === 0 ? 0 : value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const entries: string[] = [];
    for (const key of Object.keys(record).sort()) {
      const item = record[key];
      if (item !== undefined) {
        entries.push(`${JSON.stringify(key)}:${canonicalJson(item)}`);
      }
    }
    return `{${entries.join(',')}}`;
  }
  throw new Error('Unsupported value in canonicalJson');
}

export function buildTimelinePlan(
  timeline: Timeline,
  options: BuildPlanOptions = {},
): TimelinePlan {
  const tracks = [...timeline.tracks]
    .sort((a, b) => a.order - b.order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((track, idx) => ({ ...track, order: idx }));

  const trackOrder = new Map<string, number>();
  for (const track of tracks) trackOrder.set(track.id, track.order);

  const clips = [...timeline.clips].sort((a, b) => {
    const orderDiff = (trackOrder.get(a.track) ?? 0) - (trackOrder.get(b.track) ?? 0);
    if (orderDiff !== 0) return orderDiff;
    if (a.start !== b.start) return a.start - b.start;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  const brand: TimelineBrand = {
    colors: { ...(options.brand?.colors ?? {}) },
    fonts: [...(options.brand?.fonts ?? [])].sort((a, b) =>
      a.family < b.family ? -1 : a.family > b.family ? 1 : a.hash < b.hash ? -1 : 1,
    ),
  };

  const media: Record<string, PlanMediaEntry> = { ...(options.media ?? {}) };
  const payload = {
    settings: { ...timeline.settings },
    tracks,
    clips,
    brand,
    media,
  };
  const planHash = sha256Hex(canonicalJson(payload));
  return { ...payload, planHash };
}
