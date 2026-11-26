import type { Editor } from '@exec-studio/core/editor';
import type { ProjectDoc } from '@exec-studio/sync';
import type { BlockBrand } from 'exec-video/blocks';
import type { MotionClip } from 'exec-video/model';

const DEFAULT_FONTS = ['Inter', 'Plus Jakarta Sans', 'JetBrains Mono', 'Georgia', 'system-ui'] as const;

function rgbRecordToHex(raw: unknown): string | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const { r, g, b } = raw as { r?: unknown; g?: unknown; b?: unknown };
  if (typeof r !== 'number' || typeof g !== 'number' || typeof b !== 'number') return undefined;
  const toHex = (c: number) => Math.max(0, Math.min(255, Math.round(c * 255))).toString(16).padStart(2, '0');
  return `${String.fromCharCode(35)}${toHex(r)}${toHex(g)}${toHex(b)}`;
}

export function extractProjectBrand(project: ProjectDoc | null | undefined, editor?: Editor | null): BlockBrand {
  const colors: Record<string, string> = {};
  let fontFamily: string | undefined;
  if (project?.variables) {
    for (const [, entry] of project.variables.entries()) {
      const type = entry.get('type');
      const name = String(entry.get('name') ?? '').trim();
      if (!name) continue;
      const byMode = entry.get('valuesByMode') as Record<string, unknown> | undefined;
      const val = entry.get('value') ?? (byMode ? Object.values(byMode)[0] : undefined);
      if (type === 'COLOR') {
        const hex = rgbRecordToHex(val);
        if (hex) colors[name] = hex;
      } else if (type === 'STRING' && !fontFamily && /font/i.test(name) && typeof val === 'string' && val.trim()) {
        fontFamily = val.trim();
      }
    }
  }
  if (!fontFamily && editor) {
    for (const node of editor.graph.nodes.values()) {
      if (node.type === 'TEXT' && typeof node.fontFamily === 'string' && node.fontFamily.trim()) {
        fontFamily = node.fontFamily.trim();
        break;
      }
    }
  }
  return { ...(Object.keys(colors).length > 0 ? { colors } : {}), ...(fontFamily ? { fontFamily } : {}) };
}

export function extractProjectFontFamilies(project: ProjectDoc | null | undefined, editor?: Editor | null): string[] {
  const brand = extractProjectBrand(project, editor);
  const seen = new Set<string>(brand.fontFamily ? [brand.fontFamily] : []);
  for (const f of DEFAULT_FONTS) seen.add(f);
  return [...seen];
}

function cleanText(raw: string): string {
  return raw.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').replace(/\s+/g, ' ').trim();
}

export function buildAskAgentMotionPrompt(
  clip: MotionClip,
  sharedPeers?: readonly MotionClip[],
): string {
  const cleanLabel = cleanText(clip.name ?? clip.blockId ?? 'Motion clip') || 'Motion clip';
  const metaParts = [`clip id ${clip.id}`];
  if (clip.blockId) metaParts.push(`block ${clip.blockId}`);
  metaParts.push(`revision ${clip.revision}`);
  if (typeof clip.inMs === 'number' && clip.inMs > 0) {
    metaParts.push(`source in ${(clip.inMs / 1000).toFixed(2)}s`);
  }

  const extras: string[] = [];
  const controlKeys = clip.paramDefs.map((def) => cleanText(def.key)).filter(Boolean);
  if (controlKeys.length > 0) {
    const shown = controlKeys.slice(0, 12).join(', ');
    const more = controlKeys.length > 12 ? ` (+${controlKeys.length - 12} more)` : '';
    extras.push(`Editable controls: ${shown}${more}. Prefer typed video_timeline_edit set params when a matching control exists.`);
  }

  const peerIds = (sharedPeers ?? [])
    .filter((peer) => peer.id !== clip.id)
    .map((peer) => cleanText(peer.id))
    .filter(Boolean);
  if (peerIds.length > 0) {
    extras.push(
      `Shared source with ${peerIds.join(', ')}: choose shared_scope ("single" for this placement or "all" for all placements) when editing source.`,
    );
  }

  if (clip.beats && clip.beats.length > 0) {
    const beatNames = clip.beats.slice(0, 8).map((beat) => cleanText(beat.label) || beat.id);
    const more = clip.beats.length > 8 ? ` (+${clip.beats.length - 8} more)` : '';
    extras.push(`Visual beats (${clip.beats.length}): ${beatNames.join(', ')}${more}.`);
  }

  const detail = extras.length > 0 ? `${extras.join(' ')} ` : '';
  return (
    `Update motion clip "${cleanLabel}" (${metaParts.join(', ')}). ${detail}` +
    `For source edits, read its current source with video_timeline_read {clip, source: true}, change only what I ask, and save with ` +
    `video_motion_write using the version you read as expected_version. Leave other clips alone. If it reports edits that would be lost, tell me which and ask before using allow_discard. My request: `
  );
}

/** The start of a request about the picture at one moment; the person finishes the sentence in the composer. */
export function buildAskAgentFramePrompt(timecode: string): string {
  return `At ${timecode} in the video: `;
}
