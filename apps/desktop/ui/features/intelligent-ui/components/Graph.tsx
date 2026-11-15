import { useId } from 'react';

import { layoutGraph } from '../model/graph-layout.js';
import { useInCard } from './surface-context.js';
import { oneOf, tone, type Props, type Tone } from './props.js';

const NODE_STROKE: Record<Tone, string> = {
  default: 'stroke-border-strong', muted: 'stroke-border', accent: 'stroke-primary',
  success: 'stroke-success', warning: 'stroke-warning', danger: 'stroke-destructive',
};
const LINE_HEIGHT = 15;

/** A diagram the model described as nodes and edges. The layout is computed, so no coordinates are ever written. */
export function Graph({ props }: { props: Props }): React.JSX.Element | null {
  const inCard = useInCard();
  const marker = useId().replace(/:/g, '');
  const layout = layoutGraph(props.nodes, props.edges, oneOf(props.direction, ['row', 'column'] as const, 'row'));
  if (!layout) return null;
  const { nodeWidth, nodeHeight } = layout;
  const label = layout.nodes.map((node) => node.lines.join(' ')).join(', ');
  return (
    <figure role="img" aria-label={`Diagram of ${label}`} className={`min-w-0 ${inCard ? '' : 'rounded-card border border-border bg-card p-3'}`}>
      <svg viewBox={`0 0 ${layout.width} ${layout.height}`} className="mx-auto block h-auto w-full" style={{ maxWidth: layout.width }} aria-hidden="true">
        <defs>
          <marker id={marker} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0 1 L9 5 L0 9 z" className="fill-muted-foreground" />
          </marker>
        </defs>
        {layout.edges.map((edge) => (
          <path
            key={edge.key} d={edge.d} fill="none" strokeWidth={1.25} className="stroke-muted-foreground"
            {...(edge.reversed ? { markerStart: `url(#${marker})` } : { markerEnd: `url(#${marker})` })}
          />
        ))}
        {layout.nodes.map((node) => (
          <g key={node.id} transform={`translate(${node.x} ${node.y})`}>
            <rect width={nodeWidth} height={nodeHeight} rx={6} strokeWidth={1.25} className={`fill-card ${NODE_STROKE[tone(node.tone)]}`} />
            <text textAnchor="middle" className="fill-foreground text-[12px]">
              {node.lines.map((line, i) => (
                <tspan key={i} x={nodeWidth / 2} y={nodeHeight / 2 + (i - (node.lines.length - 1) / 2) * LINE_HEIGHT} dominantBaseline="central">{line}</tspan>
              ))}
            </text>
          </g>
        ))}
        {layout.edges.filter((edge) => edge.label).map((edge) => (
          <text key={`label-${edge.key}`} x={edge.labelX} y={edge.labelY} textAnchor="middle" dominantBaseline="central" strokeWidth={4} paintOrder="stroke" className="fill-muted-foreground stroke-card text-[11px]">{edge.label}</text>
        ))}
      </svg>
    </figure>
  );
}
