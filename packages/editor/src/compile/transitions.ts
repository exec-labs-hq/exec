import { framesToSec } from '../model/time.js';
import type { ClipTransition, Fps, StillMotion } from '../model/types.js';
import { round6 } from './brand.js';

function lerp(start: number, end: number, t: number): number {
  return round6(start + (end - start) * t);
}

export function buildStillMotionTween(
  clipId: string,
  stillMotion: StillMotion | undefined,
  startSec: number,
  durSec: number,
  p0 = 0,
  p1 = 1,
): string | null {
  if (!stillMotion || stillMotion === 'none' || durSec <= 0) return null;
  const target = `"#c_${clipId}"`;

  if (stillMotion === 'zoom-in') {
    const s0 = lerp(1, 1.12, p0);
    const s1 = lerp(1, 1.12, p1);
    return `tl.fromTo(${target}, { scale: ${s0} }, { scale: ${s1}, duration: ${durSec}, ease: "none" }, ${startSec});`;
  }
  if (stillMotion === 'zoom-out') {
    const s0 = lerp(1.12, 1, p0);
    const s1 = lerp(1.12, 1, p1);
    return `tl.fromTo(${target}, { scale: ${s0} }, { scale: ${s1}, duration: ${durSec}, ease: "none" }, ${startSec});`;
  }
  if (stillMotion === 'pan-left') {
    const x0 = lerp(3, -3, p0);
    const x1 = lerp(3, -3, p1);
    return `tl.fromTo(${target}, { scale: 1.12, xPercent: ${x0} }, { scale: 1.12, xPercent: ${x1}, duration: ${durSec}, ease: "none" }, ${startSec});`;
  }
  const x0 = lerp(-3, 3, p0);
  const x1 = lerp(-3, 3, p1);
  return `tl.fromTo(${target}, { scale: 1.12, xPercent: ${x0} }, { scale: 1.12, xPercent: ${x1}, duration: ${durSec}, ease: "none" }, ${startSec});`;
}

function buildFadeBlackTweens(
  prevSel: string,
  currSel: string,
  tStart: number,
  tDur: number,
  p0: number,
  p1: number,
): string[] {
  const out: string[] = [];
  const span = p1 - p0;
  const a0 = p0;
  const a1 = Math.min(0.5, p1);
  if (a1 > a0) {
    const firstDur = round6((tDur * (a1 - a0)) / span);
    const out0 = lerp(1, 0, a0 * 2);
    const out1 = lerp(1, 0, a1 * 2);
    out.push(
      out0 === 1
        ? `tl.to(${prevSel}, { opacity: ${out1}, duration: ${firstDur}, ease: "none" }, ${tStart});`
        : `tl.fromTo(${prevSel}, { opacity: ${out0} }, { opacity: ${out1}, duration: ${firstDur}, ease: "none" }, ${tStart});`,
    );
    out.push(
      `tl.fromTo(${currSel}, { opacity: 0 }, { opacity: 0, duration: ${firstDur}, ease: "none" }, ${tStart});`,
    );
  }
  const b0 = Math.max(0.5, p0);
  const b1 = p1;
  if (b1 > b0) {
    const secondDur = round6((tDur * (b1 - b0)) / span);
    const in0 = lerp(0, 1, (b0 - 0.5) * 2);
    const in1 = lerp(0, 1, (b1 - 0.5) * 2);
    if (a1 > a0) {
      const midSec = round6(tStart + (tDur * (0.5 - p0)) / span);
      out.push(
        `tl.fromTo(${currSel}, { opacity: ${in0} }, { opacity: ${in1}, duration: ${secondDur}, ease: "none", immediateRender: false }, ${midSec});`,
      );
    } else {
      out.push(
        `tl.fromTo(${prevSel}, { opacity: 0 }, { opacity: 0, duration: ${secondDur}, ease: "none" }, ${tStart});`,
      );
      out.push(
        `tl.fromTo(${currSel}, { opacity: ${in0} }, { opacity: ${in1}, duration: ${secondDur}, ease: "none" }, ${tStart});`,
      );
    }
  }
  return out;
}

export function buildTransitionTweens(
  prevClipId: string,
  currClipId: string,
  transition: ClipTransition,
  startF: number,
  fps: Fps,
  headTrimF = 0,
  clipDurF = transition.frames,
): string[] {
  const trStartLocalF = Math.max(0, headTrimF);
  const trEndLocalF = Math.min(transition.frames, trStartLocalF + clipDurF);
  if (trEndLocalF <= trStartLocalF || transition.frames <= 0) return [];

  const p0 = trStartLocalF / transition.frames;
  const p1 = trEndLocalF / transition.frames;
  const tStart = framesToSec(startF, fps);
  const tDur = framesToSec(trEndLocalF - trStartLocalF, fps);
  if (tDur <= 0) return [];

  const prevSel = `"#w_${prevClipId}"`;
  const currSel = `"#w_${currClipId}"`;

  switch (transition.kind) {
    case 'dissolve':
      return [
        `tl.fromTo(${currSel}, { opacity: ${lerp(0, 1, p0)} }, { opacity: ${lerp(0, 1, p1)}, duration: ${tDur}, ease: "none" }, ${tStart});`,
      ];
    case 'fade-black':
      return buildFadeBlackTweens(prevSel, currSel, tStart, tDur, p0, p1);
    case 'wipe-left':
      return [
        `tl.fromTo(${currSel}, { clipPath: "inset(0% 0% 0% ${lerp(100, 0, p0)}%)" }, { clipPath: "inset(0% 0% 0% ${lerp(100, 0, p1)}%)", duration: ${tDur}, ease: "none" }, ${tStart});`,
      ];
    case 'wipe-right':
      return [
        `tl.fromTo(${currSel}, { clipPath: "inset(0% ${lerp(100, 0, p0)}% 0% 0%)" }, { clipPath: "inset(0% ${lerp(100, 0, p1)}% 0% 0%)", duration: ${tDur}, ease: "none" }, ${tStart});`,
      ];
    case 'slide-left': {
      const ox0 = lerp(0, -100, p0);
      const ox1 = lerp(0, -100, p1);
      return [
        ox0 === 0
          ? `tl.to(${prevSel}, { xPercent: ${ox1}, duration: ${tDur}, ease: "none" }, ${tStart});`
          : `tl.fromTo(${prevSel}, { xPercent: ${ox0} }, { xPercent: ${ox1}, duration: ${tDur}, ease: "none" }, ${tStart});`,
        `tl.fromTo(${currSel}, { xPercent: ${lerp(100, 0, p0)} }, { xPercent: ${lerp(100, 0, p1)}, duration: ${tDur}, ease: "none" }, ${tStart});`,
      ];
    }
    case 'slide-right': {
      const ox0 = lerp(0, 100, p0);
      const ox1 = lerp(0, 100, p1);
      return [
        ox0 === 0
          ? `tl.to(${prevSel}, { xPercent: ${ox1}, duration: ${tDur}, ease: "none" }, ${tStart});`
          : `tl.fromTo(${prevSel}, { xPercent: ${ox0} }, { xPercent: ${ox1}, duration: ${tDur}, ease: "none" }, ${tStart});`,
        `tl.fromTo(${currSel}, { xPercent: ${lerp(-100, 0, p0)} }, { xPercent: ${lerp(-100, 0, p1)}, duration: ${tDur}, ease: "none" }, ${tStart});`,
      ];
    }
  }
}
