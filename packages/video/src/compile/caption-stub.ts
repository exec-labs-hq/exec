import type { CaptionClip } from '../model/types.js';
import { escapeHtmlAttr, escapeHtmlText, round6, sanitizeTokenSlug } from './brand.js';

export function renderCaptionStub(
  clip: CaptionClip,
  startSec: number,
  durSec: number,
  trackIndex: number,
  headTrimMs = 0,
  windowDurMs = Number.POSITIVE_INFINITY,
): string {
  const token = sanitizeTokenSlug(clip.colorToken);
  const scale = round6(clip.scale);
  const wordLines: string[] = [];

  for (let i = 0; i < clip.words.length; i++) {
    const word = clip.words[i]!;
    const shiftedStartMs = word.ms - headTrimMs;
    const shiftedEndMs = shiftedStartMs + word.dur;
    if (shiftedEndMs <= 0 || shiftedStartMs >= windowDurMs) continue;
    const clampedStart = Math.max(0, Math.round(shiftedStartMs));
    const clampedEnd = Number.isFinite(windowDurMs)
      ? Math.min(windowDurMs, Math.round(shiftedEndMs))
      : Math.round(shiftedEndMs);
    const clampedDur = Math.max(1, clampedEnd - clampedStart);
    wordLines.push(
      `      <span id="c_${clip.id}_w${i}" class="caption-word" data-ms="${clampedStart}" data-dur="${clampedDur}">${escapeHtmlText(word.text)}</span>`,
    );
  }

  const header = `    <div id="c_${clip.id}" class="clip caption-clip" data-start="${startSec}" data-duration="${durSec}" data-track-index="${trackIndex}" data-caption-style="${escapeHtmlAttr(clip.style)}" data-caption-position="${escapeHtmlAttr(clip.position)}" style="--caption-scale:${scale};color:var(--brand-${token}, #ffffff)">`;
  if (wordLines.length === 0) {
    return `${header}</div>`;
  }
  return `${header}\n${wordLines.join('\n')}\n    </div>`;
}
