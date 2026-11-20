import type { Tool } from '@exec-studio/core/editor';
import type { SketchStyle } from '@exec-studio/core/sketch';
import { Ban } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import { sketchTokenColor } from '../../runtime/useCanvasDrawingStyle.js';
import { ChromeButton } from './ChromeButton.js';

const palette = [
  ['Neutral', '--chart-harness-fallback'], ['Blue', '--primary'], ['Green', '--success'],
  ['Orange', '--act'], ['Red', '--destructive'],
] as const;
const field = 'h-7 rounded-sm bg-transparent px-1 type-caption text-foreground outline-none focus-visible:ring-1 focus-visible:ring-ring';

export function CanvasDrawingStyleBar({ active, style, onStyle }: {
  active: Tool; style?: SketchStyle; onStyle: (style: SketchStyle) => void;
}) {
  const [target, setTarget] = useState<'stroke' | 'fill'>('stroke');
  const bar = useRef<HTMLDivElement>(null);
  const [swatches, setSwatches] = useState<readonly (string | undefined)[]>([]);
  useLayoutEffect(() => {
    const owner = bar.current;
    if (!owner) return;
    const resolve = () => setSwatches(palette.map(([, token]) => sketchTokenColor(owner, token)));
    resolve();
    const observer = new MutationObserver(resolve);
    observer.observe(owner.ownerDocument.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme', 'style'] });
    return () => observer.disconnect();
  }, []);
  const shape = active !== 'DRAW' && active !== 'ARROW';
  const paint = shape ? target : 'stroke';
  const setPaint = (value: string | null) => onStyle(paint === 'fill'
    ? { fill: value } : { stroke: value });

  return (
    <div ref={bar} role="group" aria-label="Drawing style"
      className="flex flex-col gap-0.5 px-1">
      <div className="flex flex-wrap items-center">
        {shape && <select className={field} aria-label="Paint to change" value={target}
          onChange={event => setTarget(event.currentTarget.value === 'fill' ? 'fill' : 'stroke')}>
          <option value="stroke">Stroke</option><option value="fill">Fill</option>
        </select>}
        {palette.map(([label, token], index) => (
          <ChromeButton key={token} size="compact" tooltip={label} aria-label={`${label} ${paint}`}
            aria-pressed={Boolean(style?.[paint]) && style?.[paint] === swatches[index]}
            onClick={() => {
              const color = swatches[index];
              if (color) setPaint(color);
            }}>
            <span aria-hidden className="size-3.5 rounded-pill border border-border-strong" style={{ backgroundColor: `var(${token})` }} />
          </ChromeButton>
        ))}
        {shape && <ChromeButton size="compact" tooltip={`No ${paint}`} aria-label={`No ${paint}`}
          aria-pressed={style?.[paint] === null} onClick={() => setPaint(null)}><Ban size={14} /></ChromeButton>}
      </div>
      <div className="flex flex-wrap items-center gap-x-1">
        {paint === 'stroke' ? <>
          <select aria-label="Stroke width" value={style?.strokeWidth ?? 2} className={field}
            onChange={event => onStyle({ strokeWidth: Number(event.currentTarget.value) })}>
            {[1, 2, 4, 8].map(width => <option key={width} value={width}>{width} px</option>)}
          </select>
          <select aria-label="Stroke pattern" value={style?.strokePattern ?? 'solid'} className={field} onChange={event => {
            const value = event.currentTarget.value;
            onStyle({ strokePattern: value === 'dash' || value === 'dot' ? value : 'solid' });
          }}>
            <option value="solid">Solid</option><option value="dash">Dashed</option><option value="dot">Dotted</option>
          </select>
          {active === 'DRAW' && <select aria-label="Stroke roughness" value={style?.roughness ?? 0} className={field}
            onChange={event => onStyle({ roughness: Number(event.currentTarget.value) })}>
            <option value={0}>Smooth</option><option value={1}>Hand-drawn</option><option value={2}>Rough</option>
          </select>}
          {active === 'ARROW' && <select aria-label="Arrowhead" value={style?.arrowCap ?? 'ARROW_LINES'} className={field}
            onChange={event => onStyle({ arrowCap: event.currentTarget.value === 'ARROW_EQUILATERAL' ? 'ARROW_EQUILATERAL' : 'ARROW_LINES' })}>
            <option value="ARROW_LINES">Open head</option><option value="ARROW_EQUILATERAL">Filled head</option>
          </select>}
        </> : <select aria-label="Fill pattern" value={style?.fillPattern ?? 'solid'} className={field} onChange={event => {
          const value = event.currentTarget.value;
          onStyle({ fill: style?.fill ?? sketchTokenColor(bar.current, '--primary'), fillPattern: value === 'hatch' || value === 'crosshatch' ? value : 'solid' });
        }}>
          <option value="solid">Solid fill</option><option value="hatch">Hatch</option><option value="crosshatch">Crosshatch</option>
        </select>}
      </div>
    </div>
  );
}
