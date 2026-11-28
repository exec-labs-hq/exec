import type { PlanMediaEntry } from '../model/plan.js';
import { isCssColor } from '../model/css-color.js';
import { framesToMs } from '../model/time.js';
import type { Fps, MediaClip, ParamValue, Track } from '../model/types.js';
import {
  buildFullClipEnvelope,
  sliceEnvelopeToWindow,
  toVolumeAutomationPayload,
  type AudioMixClip,
  type VolumePoint,
} from './audio-plan.js';
import { escapeHtmlAttr, escapeSingleQuotedAttr, round6 } from './brand.js';
import type { CompileMode, CompileTarget, MediaUse, VendorAssetName } from './compile.js';
import { buildCompositionCspMetaTag } from './csp.js';
import { buildVariablesByCompScript, escapeInlineScriptSource } from './scoping.js';

export function buildBaseCss(width: number, height: number, target: CompileTarget, background?: string): string {
  const bg = background !== undefined && isCssColor(background) ? background : target === 'capture' ? 'transparent' : '#000';
  return [
    '    * { margin: 0; padding: 0; box-sizing: border-box; }',
    `    html, body { width: 100%; height: 100%; overflow: hidden; background: ${bg}; }`,
    `    #root { position: relative; width: ${width}px; height: ${height}px; overflow: hidden; background: ${bg}; }`,
    '    .clip-wrap { position: absolute; inset: 0; overflow: hidden; pointer-events: none; }',
    '    .clip { position: absolute; inset: 0; width: 100%; height: 100%; }',
    '    .motion-host, .caption-clip { overflow: hidden; pointer-events: none; }',
    '    .caption-clip { display: flex; flex-wrap: wrap; justify-content: center; gap: 0.28em; padding: 4% 8%; font-family: Inter, -apple-system, BlinkMacSystemFont, sans-serif; font-weight: 700; font-size: calc(44px * var(--caption-scale, 1)); line-height: 1.2; text-align: center; }',
    '    .caption-clip[data-caption-position="top"] { align-items: flex-start; align-content: flex-start; }',
    '    .caption-clip[data-caption-position="center"] { align-items: center; align-content: center; }',
    '    .caption-clip[data-caption-position="bottom"] { align-items: flex-end; align-content: flex-end; }',
  ].join('\n');
}

export function renderMediaClipElement(params: {
  clip: MediaClip;
  mediaEntry: PlanMediaEntry | undefined;
  track: Track | undefined;
  trackIndex: number;
  startF: number;
  durF: number;
  headTrimF: number;
  startSec: number;
  durSec: number;
  fps: Fps;
  mode: CompileMode;
  resolveMedia: (source: NonNullable<MediaClip['src']>, use: MediaUse) => string;
  fullEnvelope?: readonly VolumePoint[];
}): { html: string; audioClip?: AudioMixClip } {
  const {
    clip,
    mediaEntry,
    track,
    trackIndex,
    startF,
    durF,
    headTrimF,
    startSec,
    durSec,
    fps,
    mode,
    resolveMedia,
    fullEnvelope,
  } = params;
  const src = clip.src!;

  if (clip.mediaKind === 'image') {
    const srcUrl = resolveMedia(src, 'media');
    return {
      html: `    <div id="w_${clip.id}" class="clip-wrap">\n      <img id="c_${clip.id}" class="clip" data-start="${startSec}" data-duration="${durSec}" data-track-index="${trackIndex}" src="${escapeHtmlAttr(srcUrl)}" alt="" style="object-fit:${escapeHtmlAttr(clip.fit)}">\n    </div>`,
    };
  }

  const headTrimMs = framesToMs(headTrimF, fps);
  const inMs = clip.inMs + Math.round(headTrimMs * clip.speed);
  const mediaStartSec = round6(inMs / 1000);
  const rateAttr = clip.speed !== 1 ? ` data-playback-rate="${round6(clip.speed)}"` : '';
  const winDurMs = framesToMs(durF, fps);

  if (clip.mediaKind === 'video') {
    const use: MediaUse = mode === 'preview' && mediaEntry?.proxyReady === true ? 'proxy' : 'media';
    const srcUrl = resolveMedia(src, use);
    const srcHasAudio = src.hasAudio === true || mediaEntry?.hasAudio === true;
    const audible = !clip.muteSource && srcHasAudio;
    let automationAttr = '';
    let audioClip: AudioMixClip | undefined;

    if (audible) {
      const baseEnv = fullEnvelope ?? buildFullClipEnvelope(clip, track, fps);
      const env = sliceEnvelopeToWindow(baseEnv, headTrimMs, winDurMs);
      audioClip = {
        id: clip.id,
        hash: src.hash,
        ext: src.ext,
        startMs: framesToMs(startF, fps),
        inMs,
        durMs: winDurMs,
        speed: clip.speed,
        envelope: env,
      };
      automationAttr = ` data-automation='${escapeSingleQuotedAttr(JSON.stringify(toVolumeAutomationPayload(env)))}'`;
    }
    const mutedAttr = audible ? '' : ' muted';
    const videoVolume = audible ? '1' : '0';
    return {
      html: `    <div id="w_${clip.id}" class="clip-wrap">\n      <video id="c_${clip.id}" class="clip" data-start="${startSec}" data-duration="${durSec}" data-track-index="${trackIndex}" data-media-start="${mediaStartSec}"${rateAttr} data-volume="${videoVolume}" data-has-audio="${audible ? 'true' : 'false'}"${automationAttr} src="${escapeHtmlAttr(srcUrl)}"${mutedAttr} playsinline style="object-fit:${escapeHtmlAttr(clip.fit)}"></video>\n    </div>`,
      audioClip,
    };
  }

  const srcUrl = resolveMedia(src, 'media');
  const baseEnv = fullEnvelope ?? buildFullClipEnvelope(clip, track, fps);
  const env = sliceEnvelopeToWindow(baseEnv, headTrimMs, winDurMs);
  const automationAttr = ` data-automation='${escapeSingleQuotedAttr(JSON.stringify(toVolumeAutomationPayload(env)))}'`;
  return {
    html: `    <audio id="c_${clip.id}" data-start="${startSec}" data-duration="${durSec}" data-track-index="${trackIndex}" data-media-start="${mediaStartSec}"${rateAttr} data-volume="1"${automationAttr} src="${escapeHtmlAttr(srcUrl)}"></audio>`,
    audioClip: {
      id: clip.id,
      hash: src.hash,
      ext: src.ext,
      startMs: framesToMs(startF, fps),
      inMs,
      durMs: winDurMs,
      speed: clip.speed,
      envelope: env,
    },
  };
}

export function assembleCompositionDocument(params: {
  width: number;
  height: number;
  durationSec: number;
  target: CompileTarget;
  background?: string;
  brandCss: string;
  captionCss?: string;
  scopedStyles: readonly string[];
  bodyElements: readonly string[];
  variablesByComp: Record<string, Record<string, ParamValue>>;
  motionScripts: readonly string[];
  mainTweens: readonly string[];
  resolveVendor: (name: VendorAssetName) => string;
  motion3dSpecJson?: string;
}): string {
  const {
    width,
    height,
    durationSec,
    target,
    background,
    brandCss,
    captionCss,
    scopedStyles,
    bodyElements,
    variablesByComp,
    motionScripts,
    mainTweens,
    resolveVendor,
    motion3dSpecJson,
  } = params;

  const vendorNames: readonly VendorAssetName[] =
    motion3dSpecJson !== undefined
      ? ['hf-runtime', 'gsap', 'kit', 'motion3d-bridge']
      : ['hf-runtime', 'gsap', 'kit'];
  const vendorScripts = vendorNames
    .map((name) => resolveVendor(name))
    .filter((url) => url.length > 0)
    .map((url) => `  <script src="${escapeHtmlAttr(url)}"></script>`);
  const styleTags = [`  <style id="exec-base-styles">\n${buildBaseCss(width, height, target, background)}\n  </style>`];
  if (brandCss) {
    styleTags.push(`  <style id="exec-brand-styles">\n${brandCss}\n  </style>`);
  }
  if (captionCss) {
    styleTags.push(`  <style id="exec-caption-styles">\n${captionCss}\n  </style>`);
  }
  for (let i = 0; i < scopedStyles.length; i++) {
    styleTags.push(`  <style data-motion-style="${i}">\n    ${scopedStyles[i]!.replace(/<\/style/gi, '<\\/style')}\n  </style>`);
  }

  const scriptLines: string[] = ['    window.__timelines = window.__timelines || {};'];
  const varsLine = buildVariablesByCompScript(variablesByComp);
  if (varsLine) scriptLines.push(`    ${varsLine}`);
  for (const ms of motionScripts) scriptLines.push(`    ${ms}`);
  const mainBody = mainTweens.map((t) => `      ${t}`);
  if (durationSec > 0) mainBody.push(`      tl.to({}, { duration: ${durationSec} }, 0);`);
  scriptLines.push(
    `    (function() {\n      var tl = gsap.timeline({ paused: true });\n${mainBody.length > 0 ? `${mainBody.join('\n')}\n` : ''}      window.__timelines["main"] = tl;\n    })();`,
  );

  const rootBody = bodyElements.length > 0 ? `\n${bodyElements.join('\n')}\n  ` : '';
  const cspMetaTag =
    motion3dSpecJson !== undefined
      ? buildCompositionCspMetaTag(target, { allowMotion3DRealm: true })
      : buildCompositionCspMetaTag(target);
  const specTag =
    motion3dSpecJson !== undefined
      ? [`  <script type="application/json" id="exec-motion3d-spec">${motion3dSpecJson.replace(/<\//g, '<\\/').replace(/<!--/g, '\\u003c!--')}</script>`]
      : [];
  return [
    '<!DOCTYPE html>',
    '<html lang="en">',
    '<head>',
    '  <meta charset="UTF-8">',
    `  <meta name="viewport" content="width=${width}, height=${height}">`,
    `  ${cspMetaTag}`,
    ...vendorScripts,
    ...styleTags,
    '</head>',
    '<body>',
    `  <div id="root" data-composition-id="main" data-root="true" data-start="0" data-width="${width}" data-height="${height}" data-duration="${durationSec}">${rootBody}</div>`,
    ...specTag,
    `  <script>\n${escapeInlineScriptSource(scriptLines.join('\n'))}\n  </script>`,
    '</body>',
    '</html>\n',
  ].join('\n');
}
