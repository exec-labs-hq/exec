import { useCanvasSurface } from '../runtime/useCanvasSurface.js';

/** A pane replacement releases DOM/GL while retaining the provider's Editor. */
export function CanvasSurfacePane({ options, label = 'Canvas drawing surface' }: {
  options: Parameters<typeof useCanvasSurface>[0];
  label?: string;
}) {
  const ref = useCanvasSurface(options);
  return <canvas ref={ref} tabIndex={0} aria-label={label}
    className="absolute inset-0 h-full w-full outline-none" />;
}
