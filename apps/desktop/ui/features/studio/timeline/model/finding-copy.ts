import type { TimelineVerifyFinding } from 'exec-video/model';

export interface FindingRow {
  readonly key: string;
  readonly level: 'error' | 'warn';
  readonly title: string;
  readonly detail: string;
  /** The clips the finding is about, in order, without repeats. */
  readonly clips: readonly string[];
}

const TITLES: Readonly<Record<string, string>> = {
  missing_media: 'A file is missing',
  missing_src: 'A clip has no source',
  motion_params: 'A motion setting is off',
  muted_track: 'A track is muted',
  past_end: 'A clip runs past the end',
  short_clip: 'A clip is very short',
  silent: 'The cut has no sound',
  speech_over_music: 'Music is loud under speech',
  gap: 'There is a gap',
  range: 'A clip is out of range',
  overlap: 'Clips overlap',
  kind: 'A clip is on the wrong track',
  layers: 'Too many layers',
  limits: 'A limit was exceeded',
};

// Content hashes mean nothing to a person and wrap badly, so they never reach the screen.
const HASH = /\s*\(?"?\b[0-9a-f]{40}\b"?\)?/gu;

export const plainDetail = (message: string): string =>
  message.replace(HASH, '').replace(/\s{2,}/gu, ' ').replace(/\s+([.,])/gu, '$1').trim();

/** Rows for the findings panel: errors first, the same finding on several clips merged into one row, hashes removed. */
export function findingRows(findings: readonly TimelineVerifyFinding[]): FindingRow[] {
  const rows = new Map<string, FindingRow>();
  for (const f of findings) {
    const detail = plainDetail(f.message);
    const key = `${f.level}|${f.code}|${detail}`;
    const prior = rows.get(key);
    const clips = [...(prior?.clips ?? []), ...(f.clip && !prior?.clips.includes(f.clip) ? [f.clip] : [])];
    rows.set(key, { key, level: f.level, title: TITLES[f.code] ?? 'Check this', detail, clips });
  }
  return [...rows.values()].sort((a, b) => Number(b.level === 'error') - Number(a.level === 'error'));
}
