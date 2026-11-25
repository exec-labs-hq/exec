import { AnimatedExecWordmark } from './brand/AnimatedExecWordmark.js';
import { ParticleExecWordmark } from './brand/ParticleExecWordmark.js';

export { ParticleExecWordmark } from './brand/ParticleExecWordmark.js';
export type { ParticleExecWordmarkProps } from './brand/ParticleExecWordmark.js';

export interface ExecWordmarkProps {
  className?: string;
  variant?: 'particles' | 'svg';
  width?: number;
  height?: number;
}

/** The canonical compact Exec wordmark shared across product entry surfaces. */
export function ExecWordmark({
  className = '',
  variant = 'particles',
  width,
  height,
}: ExecWordmarkProps): React.JSX.Element {
  if (variant === 'svg') {
    return <AnimatedExecWordmark className={className} />;
  }
  return (
    <ParticleExecWordmark
      className={className}
      width={width}
      height={height}
    />
  );
}
