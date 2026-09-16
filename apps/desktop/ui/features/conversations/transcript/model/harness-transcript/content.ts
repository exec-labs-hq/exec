import type { HarnessContentBlock } from '../../../../../entities/harness/model/content.js';
import type { GenericContentFallback } from './contracts.js';

export type ArtifactPresentation = 'text' | 'image' | 'binary';

export function artifactPresentation(mediaType: string | null): ArtifactPresentation {
  const normalized = mediaType?.toLowerCase() ?? '';
  if (normalized.startsWith('image/')) return 'image';
  if (
    normalized.startsWith('text/')
    || normalized.includes('json')
    || normalized.includes('xml')
    || normalized.includes('javascript')
    || normalized.includes('typescript')
    || normalized.includes('yaml')
  ) return 'text';
  return 'binary';
}

export function artifactFileName(label: string, mediaType: string | null): string {
  const presentation = artifactPresentation(mediaType);
  const subtype = mediaType?.split('/')[1]?.split(/[;+]/)[0]?.replace(/[^a-z0-9]/gi, '');
  const extension = presentation === 'text' ? 'txt' : subtype || 'bin';
  return `${label}.${extension}`;
}

/** A body-free, forward-compatible projection for semantics this build does not know. */
export function genericContentFallback(block: HarnessContentBlock): GenericContentFallback {
  return {
    label: block.label?.trim() || 'Saved content',
    semanticType: block.semanticType,
    ...(block.relation ? { relation: block.relation } : {}),
    metadataKeys: Object.keys(block.metadata ?? {}).sort().slice(0, 8),
    localOutput: block.storage.kind === 'artifact',
    complete: block.complete,
  };
}

const INSPECTABLE_SEMANTIC_TYPES = new Set([
  'file.change',
  'file.changes',
  'source.reference',
  'image.path',
  'plan.text',
  'tool.exit',
  'tool.identity',
  'tool.input',
  'tool.output',
  'web.search.query',
]);

/** Exact bounded content for semantics whose presentation contract this build understands. */
export function inspectableContent(block: HarnessContentBlock): string | null {
  const known = INSPECTABLE_SEMANTIC_TYPES.has(block.semanticType)
    || block.semanticType.startsWith('assistant.')
    || block.semanticType.startsWith('process.')
    || block.semanticType.startsWith('tool.')
    || block.semanticType.startsWith('tool.input.')
    || block.semanticType.startsWith('tool.output.');
  if (!known) return null;
  switch (block.storage.kind) {
    case 'inline_text':
      return block.storage.text;
    case 'inline_json':
      return JSON.stringify(block.storage.value, null, 2);
    case 'reference': {
      const target = block.storage.target;
      if (target.kind === 'file') return target.path;
      if (target.kind === 'url') return target.url;
      if (target.kind === 'source') {
        return `${target.path}:${target.line}${target.column ? `:${target.column}` : ''}`;
      }
      return 'Reference is unavailable';
    }
    case 'artifact':
      return null;
  }
}
