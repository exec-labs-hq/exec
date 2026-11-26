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

export function buildAskAgentMotionPrompt(clip: MotionClip): string {
  const rawLabel = clip.name ?? clip.blockId ?? 'Motion clip';
  const cleanLabel = rawLabel.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').replace(/\s+/g, ' ').trim() || 'Motion clip';
  const blockTag = clip.blockId ? `, block ${clip.blockId}` : '';
  return (
    `Update motion clip "${cleanLabel}" (clip id ${clip.id}${blockTag}, revision ${clip.revision}). ` +
    `Read its current source with video_timeline_read {clip, source: true}, change only what I ask, and save with ` +
    `video_motion_write using the version you read as expected_version. Leave other clips alone. If it reports edits that would be lost, tell me which and ask before using allow_discard. My request: `
  );
}

/** The start of a request about the picture at one moment; the person finishes the sentence in the composer. */
export function buildAskAgentFramePrompt(timecode: string): string {
  return `At ${timecode} in the video: `;
}
