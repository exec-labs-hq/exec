import execWordmarkBlack from '../../src-tauri/icons/text-only-black/exec-text-only-black-128x128.png';
import execWordmarkWhite from '../../src-tauri/icons/text-only-white/exec-text-only-white-128x128.png';

interface ExecBrandHeaderProps {
  onOpenProfile: () => void;
  className?: string;
}

/** Shared home-brand block for Exec surfaces. Keep Work and Code visually in lockstep. */
export function ExecBrandHeader({ onOpenProfile, className = '' }: ExecBrandHeaderProps): React.JSX.Element {
  return (
    <header className={`flex flex-col items-start ${className}`}>
      <div className="relative h-7 w-20 overflow-hidden">
        <img className="absolute left-0 top-1/2 h-20 w-20 -translate-y-1/2 object-contain dark:hidden" src={execWordmarkBlack} alt="Exec" />
        <img className="absolute left-0 top-1/2 hidden h-20 w-20 -translate-y-1/2 object-contain dark:block" src={execWordmarkWhite} alt="Exec" />
      </div>
      <div className="mt-1 flex items-center gap-2 pl-1 text-[12.5px] text-muted-foreground">
        <span>Free Plan</span>
        <span aria-hidden="true">·</span>
        <button
          type="button"
          onClick={onOpenProfile}
          className="rounded-sm text-primary transition-colors duration-(--duration-fast) hover:text-primary/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
        >
          Upgrade plan
        </button>
      </div>
    </header>
  );
}
