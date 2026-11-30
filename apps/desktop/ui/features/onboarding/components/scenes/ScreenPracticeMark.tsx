import { screenArea, type ScreenPoint, type ScreenTool } from '../../model/screen-practice.js';

export function ScreenPracticeMark({ points, tool, dragging }: {
  points: readonly ScreenPoint[]; tool: ScreenTool; dragging: boolean;
}): React.JSX.Element | null {
  if (points.length < 2) return null;
  const { x, y, width, height } = screenArea(points);
  return (
    <svg aria-hidden="true" className="pointer-events-none absolute inset-0 size-full overflow-visible" viewBox="0 0 100 100" preserveAspectRatio="none">
      {tool === 'area' ? (
        <>
          <path d={`M0 0H100V100H0Z M${x} ${y}h${width}v${height}h${-width}Z`} fillRule="evenodd" className="fill-background/65" />
          <rect
            x={x} y={y} width={width} height={height} fill="none" className="stroke-icon-foreground"
            strokeWidth="1" strokeDasharray={dragging ? undefined : '3 3'} vectorEffect="non-scaling-stroke"
          />
        </>
      ) : (
        <polyline points={points.map(([x, y]) => `${x},${y}`).join(' ')} fill="none" className="stroke-agent" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
      )}
    </svg>
  );
}
