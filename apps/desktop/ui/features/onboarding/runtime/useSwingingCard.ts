import { useEffect, type RefObject } from 'react';

export interface SwingingCardRefs {
  /** The positioned area the card hangs in. Its top edge is where the lanyard is fixed. */
  stage: RefObject<HTMLDivElement | null>;
  /** The card. It is placed by this hook and must be the element that receives the pointer. */
  card: RefObject<HTMLDivElement | null>;
  /** The two lanyard strings, each a path from its own fixing point at the top to the card's clip. */
  strapLeft: RefObject<SVGPathElement | null>;
  strapRight: RefObject<SVGPathElement | null>;
  /** The swivel where both strings meet the card. */
  joint: RefObject<SVGCircleElement | null>;
}

/** How far apart the two strings are fixed at the top, in px. */
const STRAP_SPREAD = 58;

/** Distance from the card's top edge to the hole the strap clips to, in px. */
export const CLIP_OFFSET = 14;

const GRAVITY = 2600;
const AIR_DRAG = 1.5;
/** The fastest a flick may spin the card, in degrees per second, so a wild swipe is still a spin and not a blur. */
const MAX_SPIN = 1100;
const TILT_STIFFNESS = 110;
const TILT_DAMPING = 7;
const SPIN_STIFFNESS = 38;
const SPIN_DAMPING = 2.6;
const REST_SPEED = 2;

const clamp = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value));

/**
 * A card on a two-string lanyard that swings like the real thing: rigid strings pinned at the top, gravity,
 * a little air drag, and a card that lags and wobbles behind the strap. Drag it anywhere inside the
 * stage; let go and it swings back, and a flick makes it spin around its own axis.
 *
 * The loop runs only while something is moving. At rest it stops, it also stops while the window is
 * hidden, and a person who asks for reduced motion gets a still card they can still drag.
 * Everything is written straight to the DOM, so a frame never re-renders React.
 */
export function useSwingingCard({ stage, card, strapLeft, strapRight, joint }: SwingingCardRefs): void {
  useEffect(() => {
    const stageEl = stage.current;
    const cardEl = card.current;
    const leftEl = strapLeft.current;
    const rightEl = strapRight.current;
    const jointEl = joint.current;
    if (!stageEl || !cardEl || !leftEl || !rightEl || !jointEl) return undefined;
    const doc = stageEl.ownerDocument;
    const win = doc.defaultView;
    if (!win) return undefined;
    const reduced = win.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ?? false;

    let ax = 0;
    let len = 160;
    let px = 0; let py = 0; let vx = 0; let vy = 0;
    let rot = 0; let rotV = 0; let ry = 0; let ryV = 0;
    let drag: { id: number; offX: number; offY: number } | null = null;
    let pointerVx = 0; let lastMove = 0; let lastX = 0;
    let moving = false;
    let raf = 0; let lastFrame = 0;
    const target = (): { rot: number; ry: number } => {
      const tilt = -Math.atan2(px - ax, py) * (180 / Math.PI);
      const spinHome = Math.round(ry / 360) * 360;
      return { rot: tilt, ry: drag ? clamp(pointerVx * 0.03, -35, 35) : spinHome };
    };

    const render = (): void => {
      cardEl.style.transform = `translate3d(${px}px, ${py}px, 0) rotate(${rot}deg) rotateY(${ry}deg)`;
      // The strings bow a little when they are slack, as they do while the card is held close.
      const dist = Math.hypot(px - ax, py);
      const bow = Math.min(40, Math.max(0, len - dist)) * 0.6;
      leftEl.setAttribute('d', `M ${ax - STRAP_SPREAD} -12 Q ${(ax - STRAP_SPREAD + px) / 2 - bow} ${py / 2} ${px} ${py}`);
      rightEl.setAttribute('d', `M ${ax + STRAP_SPREAD} -12 Q ${(ax + STRAP_SPREAD + px) / 2 + bow} ${py / 2} ${px} ${py}`);
      jointEl.setAttribute('cx', String(px));
      jointEl.setAttribute('cy', String(py));
      // Which side faces the viewer. Chosen here rather than with backface-visibility, which WebKit
      // draws wrongly on a rounded, clipped card.
      cardEl.dataset.face = Math.cos((ry * Math.PI) / 180) >= 0 ? 'front' : 'back';
      cardEl.style.setProperty('--sheen', `${50 + clamp(rot * 3 + Math.sin((ry * Math.PI) / 180) * 45, -90, 190)}%`);
    };

    const hang = (): void => { px = ax; py = len; vx = 0; vy = 0; rot = 0; rotV = 0; ry = 0; ryV = 0; };

    const step = (dt: number): boolean => {
      if (!drag) {
        vy += GRAVITY * dt;
        const damp = Math.exp(-AIR_DRAG * dt);
        vx *= damp; vy *= damp;
        px += vx * dt; py += vy * dt;
        const dx = px - ax; const dist = Math.hypot(dx, py);
        if (dist > len) {
          const nx = dx / dist; const ny = py / dist;
          px = ax + nx * len; py = ny * len;
          const radial = vx * nx + vy * ny;
          if (radial > 0) { vx -= nx * radial; vy -= ny * radial; }
        }
      }
      const goal = target();
      rotV += (TILT_STIFFNESS * (goal.rot - rot) - TILT_DAMPING * rotV) * dt;
      rot += rotV * dt;
      ryV += (SPIN_STIFFNESS * (goal.ry - ry) - SPIN_DAMPING * ryV) * dt;
      ry += ryV * dt;
      return drag !== null || Math.hypot(vx, vy) > REST_SPEED || Math.abs(rotV) > REST_SPEED
        || Math.abs(ryV) > REST_SPEED || Math.abs(goal.rot - rot) > 0.1 || Math.abs(goal.ry - ry) > 0.2;
    };

    const frame = (now: number): void => {
      if (doc.hidden) {
        raf = 0;
        return;
      }
      const dt = Math.min(1 / 30, Math.max(0.001, (now - lastFrame) / 1000));
      lastFrame = now;
      // Two half-steps keep the strap stiff at the larger frame gaps.
      const first = step(dt / 2);
      moving = step(dt / 2) || first;
      render();
      raf = moving && !doc.hidden ? win.requestAnimationFrame(frame) : 0;
      if (!moving) { ry = Math.round(ry / 360) * 360; rotV = 0; ryV = 0; vx = 0; vy = 0; render(); }
    };
    const wake = (): void => {
      if (raf !== 0 || doc.hidden) return;
      lastFrame = win.performance.now();
      raf = win.requestAnimationFrame(frame);
    };

    const place = (): void => {
      const { clientWidth: width, clientHeight: height } = stageEl;
      ax = width / 2;
      // As long as the panel allows while the whole card stays in view, like a lanyard worn at the chest.
      len = clamp(height - cardEl.offsetHeight - 64, 80, 240);
      if (!drag) { hang(); render(); }
    };
    place();
    if (!reduced) { px = ax + Math.sin(0.6) * len; py = Math.cos(0.6) * len; moving = true; render(); wake(); }
    const ResizeObs = win.ResizeObserver ?? ResizeObserver;
    const observer = new ResizeObs(place);
    observer.observe(stageEl);

    const stagePoint = (event: PointerEvent): { x: number; y: number } => {
      const box = stageEl.getBoundingClientRect();
      return { x: event.clientX - box.left, y: event.clientY - box.top };
    };
    const onDown = (event: PointerEvent): void => {
      if (drag) return;
      const at = stagePoint(event);
      drag = { id: event.pointerId, offX: at.x - px, offY: at.y - py };
      pointerVx = 0; lastMove = event.timeStamp; lastX = at.x;
      cardEl.setPointerCapture?.(event.pointerId);
      if (!reduced) {
        moving = true;
        wake();
      }
    };
    const onMove = (event: PointerEvent): void => {
      if (!drag || event.pointerId !== drag.id) return;
      const at = stagePoint(event);
      const span = Math.max(1, event.timeStamp - lastMove);
      pointerVx = pointerVx * 0.6 + ((at.x - lastX) / span) * 1000 * 0.4;
      lastMove = event.timeStamp; lastX = at.x;
      let nx = at.x - drag.offX; let ny = at.y - drag.offY;
      const dist = Math.hypot(nx - ax, ny);
      if (dist > len) { nx = ax + ((nx - ax) / dist) * len; ny = (ny / dist) * len; }
      if (reduced) {
        px = nx; py = ny; vx = 0; vy = 0; rot = 0; ry = 0; moving = false;
        render();
        return;
      }
      vx = vx * 0.5 + ((nx - px) / span) * 500;
      vy = vy * 0.5 + ((ny - py) / span) * 500;
      px = nx; py = ny;
      moving = true;
      wake();
    };
    const onUp = (event: PointerEvent): void => {
      if (!drag || event.pointerId !== drag.id) return;
      drag = null;
      if (reduced) {
        pointerVx = 0;
        hang();
        moving = false;
        render();
        return;
      }
      ryV = clamp(ryV + pointerVx * 0.55, -MAX_SPIN, MAX_SPIN);
      pointerVx = 0;
      moving = true;
      wake();
    };
    const onVisibility = (): void => {
      if (doc.hidden) {
        if (raf !== 0) {
          win.cancelAnimationFrame(raf);
          raf = 0;
        }
        return;
      }
      if (moving) wake();
    };
    cardEl.addEventListener('pointerdown', onDown);
    cardEl.addEventListener('pointermove', onMove);
    cardEl.addEventListener('pointerup', onUp);
    cardEl.addEventListener('pointercancel', onUp);
    doc.addEventListener('visibilitychange', onVisibility);
    return () => {
      win.cancelAnimationFrame(raf);
      raf = 0;
      moving = false;
      observer.disconnect();
      cardEl.removeEventListener('pointerdown', onDown);
      cardEl.removeEventListener('pointermove', onMove);
      cardEl.removeEventListener('pointerup', onUp);
      cardEl.removeEventListener('pointercancel', onUp);
      doc.removeEventListener('visibilitychange', onVisibility);
    };
  }, [stage, card, strapLeft, strapRight, joint]);
}
