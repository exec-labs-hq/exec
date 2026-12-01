import { AnimatedExecWordmark } from '../../../components/brand/AnimatedExecWordmark.js';
import { isOssMode } from '../../../platform/oss/oss-mode.js';

interface ExecBrandHeaderProps {
  onOpenProfile: () => void;
  className?: string;
}

/** Shared home-brand block for Exec surfaces. Keep Work and Code visually in lockstep. */
export function ExecBrandHeader({ onOpenProfile, className = '' }: ExecBrandHeaderProps): React.JSX.Element {
  return (
    <header className={`flex flex-col items-start ${className}`}>
      <AnimatedExecWordmark />
      <div className="mt-1 flex items-center gap-1.5 pl-1 text-[12.5px] text-muted-foreground">
        {isOssMode() ? (
          <span>Open-source mode</span>
        ) : (
          <>
            <span>Free Plan</span>
            <span aria-hidden="true">-</span>
            <button type="button" onClick={onOpenProfile} className="rounded-sm text-primary transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70">
              Upgrade plan
            </button>
          </>
        )}
      </div>
    </header>
  );
}
