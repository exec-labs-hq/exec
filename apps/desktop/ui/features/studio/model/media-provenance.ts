import type { ProjectDoc } from '@exec-studio/sync';
import { imageProvenance, provenanceLine } from './image-provenance.js';

export type MediaNodeKind = 'image' | 'video' | 'audio';

export interface MediaProvenance {
  source: 'generated' | 'imported' | 'unknown';
  mediaKind: MediaNodeKind;
  generationKind: string | null;
  model: string | null;
  resolution: string | null;
  aspectRatio: string | null;
  lengthS: number | null;
  instrumental: boolean | null;
  voice: string | null;
}

function outputHashes(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    if (typeof entry === 'string') return [entry];
    const hash = (entry as { hash?: unknown } | null)?.hash;
    return typeof hash === 'string' ? [hash] : [];
  });
}

const asStr = (value: unknown): string | null =>
  typeof value === 'string' && value.length > 0 ? value : null;
const asNum = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;
const asBool = (value: unknown): boolean | null =>
  typeof value === 'boolean' ? value : null;

export function mediaProvenance(
  project: ProjectDoc,
  hash: string,
  fallbackKind: MediaNodeKind = 'image',
): MediaProvenance {
  const media = project.media.get(hash);
  const rawKind = media?.get('kind');
  const mediaKind: MediaNodeKind =
    rawKind === 'audio' || rawKind === 'video' ? rawKind : fallbackKind;

  if (mediaKind === 'image') {
    const img = imageProvenance(project, hash);
    return {
      source: img.source,
      mediaKind: 'image',
      generationKind: img.source === 'generated' ? 'image' : null,
      model: img.model,
      resolution: img.resolution,
      aspectRatio: img.aspectRatio,
      lengthS: null,
      instrumental: null,
      voice: null,
    };
  }

  for (const record of project.generations.values()) {
    if (record.get('state') !== 'done') continue;
    if (!outputHashes(record.get('outputs')).includes(hash)) continue;
    const params = (record.get('params') ?? {}) as Record<string, unknown>;
    return {
      source: 'generated',
      mediaKind,
      generationKind: asStr(record.get('kind')) ?? mediaKind,
      model: asStr(record.get('model')),
      resolution: asStr(params.resolution),
      aspectRatio: asStr(params.aspect_ratio),
      lengthS: asNum(params.length_s),
      instrumental: asBool(params.instrumental),
      voice: asStr(params.voice),
    };
  }

  const sourceField = media?.get('source');
  const source =
    sourceField === 'imported'
      ? 'imported'
      : sourceField === 'generated'
        ? 'generated'
        : 'unknown';
  return {
    source,
    mediaKind,
    generationKind: null,
    model: null,
    resolution: null,
    aspectRatio: null,
    lengthS: null,
    instrumental: null,
    voice: null,
  };
}

export function mediaProvenanceLine(
  provenance: MediaProvenance,
  names?: ReadonlyMap<string, string>,
): string | null {
  if (provenance.mediaKind === 'image') {
    return provenanceLine(
      {
        source: provenance.source,
        model: provenance.model,
        resolution: provenance.resolution,
        aspectRatio: provenance.aspectRatio,
      },
      names,
    );
  }
  const noun = provenance.mediaKind === 'audio' ? 'audio' : 'video';
  if (provenance.source === 'imported') return `Imported ${noun}`;
  if (provenance.source !== 'generated') return null;

  const ref = provenance.model;
  const model = ref ? (names?.get(ref) ?? ref.split('/').at(-1) ?? ref) : null;
  const details: string[] = [];
  if (model) details.push(model);
  if (provenance.voice) details.push(provenance.voice);
  if (provenance.lengthS !== null) details.push(`${provenance.lengthS}s`);
  if (provenance.instrumental === true) details.push('Instrumental');
  return details.length ? details.join(' · ') : `Generated ${noun}`;
}
