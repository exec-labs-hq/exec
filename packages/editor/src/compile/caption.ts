import type { CaptionClip, CaptionWord } from '../model/types.js';
import { escapeHtmlAttr, escapeHtmlText, round6, sanitizeTokenSlug } from './brand.js';
import { groupCaptionWords, type CaptionGroupOptions, type IndexedCaptionWord } from './caption-words.js';

export interface RenderCaptionParams {
  clip: CaptionClip;
  startSec: number;
  durSec: number;
  trackIndex: number;
  headTrimMs?: number;
  windowDurMs?: number;
  brandFontFamily?: string;
  isVertical?: boolean;
  groupOptions?: CaptionGroupOptions;
}

export interface RenderedCaptionClip {
  html: string;
  tweens: string[];
}

export function buildCaptionStylesCss(): string {
  return [
    '    .caption-clip { text-shadow: 0 2px 10px rgba(0, 0, 0, 0.65); }',
    '    .caption-clip .caption-line { position: absolute; left: 8%; right: 8%; width: fit-content; max-width: 84%; margin-left: auto; margin-right: auto; display: flex; flex-wrap: wrap; justify-content: center; gap: 0.28em; opacity: 0; }',
    '    .caption-clip[data-caption-position="top"] .caption-line { top: 8%; }',
    '    .caption-clip[data-caption-aspect="vertical"][data-caption-position="top"] .caption-line { top: 9%; }',
    '    .caption-clip[data-caption-position="center"] .caption-line { top: 0; bottom: 0; height: fit-content; margin-top: auto; margin-bottom: auto; }',
    '    .caption-clip[data-caption-position="bottom"] .caption-line { bottom: 8%; }',
    '    .caption-clip[data-caption-aspect="vertical"][data-caption-position="bottom"] .caption-line { bottom: 19%; }',
    '    .caption-clip .caption-word { display: inline-block; }',
    '    .caption-clip[data-caption-style="pop"] .caption-word { opacity: 0; }',
    '    .caption-clip[data-caption-style="karaoke"] .caption-word { opacity: 0.38; }',
    '    .caption-clip[data-caption-style="lines"] .caption-line { padding: 0.2em 0.55em; border-radius: 0.28em; background: rgba(0, 0, 0, 0.62); }',
    '    .caption-clip[data-caption-style="minimal"] { font-weight: 500; letter-spacing: 0.01em; }',
  ].join('\n');
}

export function resolveCaptionColorCssVar(colorToken: string): string {
  const trimmed = colorToken.trim();
  if (trimmed.startsWith('--')) {
    const customSlug = sanitizeTokenSlug(trimmed.slice(2));
    return `var(--${customSlug}, #ffffff)`;
  }
  const slug = sanitizeTokenSlug(trimmed);
  return `var(--brand-${slug}, var(--${slug}, #ffffff))`;
}

function escapeInlineFontFamily(family: string): string {
  return family.replace(/["\\;{}<>\r\n\f]/gu, '').trim();
}

function shiftAndClampWords(
  words: readonly CaptionWord[],
  headTrimMs: number,
  windowDurMs: number,
): IndexedCaptionWord[] {
  const visible: IndexedCaptionWord[] = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    const shiftedStart = w.ms - headTrimMs;
    const shiftedEnd = shiftedStart + w.dur;
    if (shiftedEnd <= 0 || shiftedStart >= windowDurMs) continue;
    const clampedStart = Math.max(0, Math.round(shiftedStart));
    const clampedEnd = Number.isFinite(windowDurMs)
      ? Math.min(Math.round(windowDurMs), Math.round(shiftedEnd))
      : Math.round(shiftedEnd);
    const clampedDur = Math.max(1, clampedEnd - clampedStart);
    visible.push({ ms: clampedStart, dur: clampedDur, text: w.text, index: i });
  }
  return visible;
}

function buildStyleTweens(
  clip: CaptionClip,
  startSec: number,
  durSec: number,
  groups: ReadonlyArray<{ index: number; startMs: number; endMs: number; words: IndexedCaptionWord[] }>,
): string[] {
  const tweens: string[] = [];
  const clipEndSec = round6(startSec + durSec);

  for (let g = 0; g < groups.length; g++) {
    const group = groups[g]!;
    const nextGroup = g + 1 < groups.length ? groups[g + 1] : undefined;
    const gStartSec = round6(startSec + group.startMs / 1000);
    const rawEndSec = round6(startSec + group.endMs / 1000);
    const maxEndSec = nextGroup
      ? Math.min(clipEndSec, round6(startSec + nextGroup.startMs / 1000))
      : clipEndSec;
    const gEndSec = round6(Math.max(gStartSec + 0.001, Math.min(rawEndSec, maxEndSec)));
    const gDurSec = round6(Math.max(0.001, gEndSec - gStartSec));
    const groupSel = `"#c_${clip.id}_g${g}"`;

    if (clip.style === 'pop') {
      tweens.push(`tl.set(${groupSel}, { opacity: 1 }, ${gStartSec});`);
      for (const word of group.words) {
        const wStartSec = round6(startSec + word.ms / 1000);
        const wDurSec = Math.max(0.04, word.dur / 1000);
        const popDur = round6(Math.min(0.16, Math.max(0.04, wDurSec * 0.6)));
        tweens.push(
          `tl.fromTo("#c_${clip.id}_w${word.index}", { opacity: 0, scale: 0.78, y: 6 }, { opacity: 1, scale: 1, y: 0, duration: ${popDur}, ease: "back.out(1.7)" }, ${wStartSec});`,
        );
      }
      if (gEndSec < clipEndSec) {
        tweens.push(`tl.set(${groupSel}, { opacity: 0 }, ${gEndSec});`);
      }
    } else if (clip.style === 'karaoke') {
      tweens.push(`tl.set(${groupSel}, { opacity: 1 }, ${gStartSec});`);
      for (const word of group.words) {
        const wStartSec = round6(startSec + word.ms / 1000);
        const wEndSec = round6(Math.min(gEndSec, startSec + (word.ms + word.dur) / 1000));
        const spanSec = Math.max(0.02, wEndSec - wStartSec);
        const hiDur = round6(Math.min(0.08, spanSec * 0.45));
        const wordSel = `"#c_${clip.id}_w${word.index}"`;
        tweens.push(
          `tl.to(${wordSel}, { opacity: 1, scale: 1.02, y: -2, duration: ${hiDur}, ease: "power2.out" }, ${wStartSec});`,
        );
        const tailRoom = round6(gEndSec - wEndSec);
        if (tailRoom >= 0.04) {
          const settleDur = round6(Math.min(0.08, tailRoom));
          tweens.push(
            `tl.to(${wordSel}, { opacity: 0.85, scale: 1, y: 0, duration: ${settleDur}, ease: "power1.out" }, ${wEndSec});`,
          );
        } else {
          tweens.push(`tl.set(${wordSel}, { opacity: 0.85, scale: 1, y: 0 }, ${wEndSec});`);
        }
      }
      if (gEndSec < clipEndSec) {
        tweens.push(`tl.set(${groupSel}, { opacity: 0 }, ${gEndSec});`);
      }
    } else if (clip.style === 'lines') {
      const inDur = round6(Math.min(0.18, gDurSec * 0.35));
      tweens.push(
        `tl.fromTo(${groupSel}, { opacity: 0, y: 12 }, { opacity: 1, y: 0, duration: ${inDur}, ease: "power2.out" }, ${gStartSec});`,
      );
      const outDur = round6(Math.min(0.14, gDurSec * 0.3));
      const outStart = round6(Math.max(gStartSec + inDur, gEndSec - outDur));
      const actualOutDur = round6(gEndSec - outStart);
      if (actualOutDur >= 0.02) {
        tweens.push(
          `tl.to(${groupSel}, { opacity: 0, y: -4, duration: ${actualOutDur}, ease: "power2.in" }, ${outStart});`,
        );
      } else if (gEndSec < clipEndSec) {
        tweens.push(`tl.set(${groupSel}, { opacity: 0 }, ${gEndSec});`);
      }
    } else {
      const inDur = round6(Math.min(0.1, gDurSec * 0.25));
      tweens.push(
        `tl.fromTo(${groupSel}, { opacity: 0 }, { opacity: 1, duration: ${inDur}, ease: "none" }, ${gStartSec});`,
      );
      const outDur = round6(Math.min(0.1, gDurSec * 0.25));
      const outStart = round6(Math.max(gStartSec + inDur, gEndSec - outDur));
      const actualOutDur = round6(gEndSec - outStart);
      if (actualOutDur >= 0.02) {
        tweens.push(
          `tl.to(${groupSel}, { opacity: 0, duration: ${actualOutDur}, ease: "none" }, ${outStart});`,
        );
      } else if (gEndSec < clipEndSec) {
        tweens.push(`tl.set(${groupSel}, { opacity: 0 }, ${gEndSec});`);
      }
    }
  }
  return tweens;
}

export function renderCaptionClip(params: RenderCaptionParams): RenderedCaptionClip {
  const {
    clip,
    startSec,
    durSec,
    trackIndex,
    headTrimMs = 0,
    windowDurMs = Number.POSITIVE_INFINITY,
    brandFontFamily,
    isVertical = false,
    groupOptions,
  } = params;

  const colorVar = resolveCaptionColorCssVar(clip.colorToken);
  const scale = round6(clip.scale);
  const safeFont = brandFontFamily ? escapeInlineFontFamily(brandFontFamily) : '';
  const fontRule = safeFont
    ? `;font-family:'${escapeHtmlAttr(safeFont)}', Inter, -apple-system, BlinkMacSystemFont, sans-serif`
    : '';
  const aspectAttr = isVertical ? ' data-caption-aspect="vertical"' : '';

  const visibleWords = shiftAndClampWords(clip.words, headTrimMs, windowDurMs);
  const rawGroups = groupCaptionWords(visibleWords, groupOptions);
  // Remap group word original indices to clip.words indices preserved on visibleWords
  const groups = rawGroups.map((g) => ({
    index: g.index,
    startMs: g.startMs,
    endMs: g.endMs,
    words: g.words.map((gw) => ({
      ms: gw.ms,
      dur: gw.dur,
      text: gw.text,
      index: visibleWords[gw.index]!.index,
    })),
  }));

  const header = `    <div id="c_${clip.id}" class="clip caption-clip" data-start="${startSec}" data-duration="${durSec}" data-track-index="${trackIndex}" data-caption-style="${escapeHtmlAttr(clip.style)}" data-caption-position="${escapeHtmlAttr(clip.position)}"${aspectAttr} style="--caption-scale:${scale};--caption-color:${colorVar};color:${colorVar}${fontRule}">`;

  if (groups.length === 0) {
    return { html: `${header}</div>`, tweens: [] };
  }

  const groupBlocks: string[] = [];
  for (let g = 0; g < groups.length; g++) {
    const group = groups[g]!;
    const spans = group.words.map(
      (w) =>
        `        <span id="c_${clip.id}_w${w.index}" class="caption-word" data-ms="${w.ms}" data-dur="${w.dur}">${escapeHtmlText(w.text)}</span>`,
    );
    groupBlocks.push(
      `      <span id="c_${clip.id}_g${g}" class="caption-line" data-start-ms="${group.startMs}" data-end-ms="${group.endMs}">\n${spans.join('\n')}\n      </span>`,
    );
  }

  const tweens = buildStyleTweens(clip, startSec, durSec, groups);
  return {
    html: `${header}\n${groupBlocks.join('\n')}\n    </div>`,
    tweens,
  };
}

export function renderCaptionStub(
  clip: CaptionClip,
  startSec: number,
  durSec: number,
  trackIndex: number,
  headTrimMs = 0,
  windowDurMs = Number.POSITIVE_INFINITY,
): string {
  return renderCaptionClip({ clip, startSec, durSec, trackIndex, headTrimMs, windowDurMs }).html;
}
