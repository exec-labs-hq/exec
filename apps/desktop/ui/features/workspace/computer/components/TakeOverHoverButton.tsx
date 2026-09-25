import React from 'react';

interface TakeOverHoverButtonProps {
  onTakeOver: () => void;
  onReturnToSandbox: () => void;
  takenOver?: boolean;
}

export function TakeOverHoverButton({
  onTakeOver,
  onReturnToSandbox,
  takenOver = false,
}: TakeOverHoverButtonProps): React.JSX.Element {
  return (
    <div
      className={`absolute top-3.5 right-3.5 z-20 transition-all duration-(--duration-fast) ${
        takenOver
          ? 'opacity-100 pointer-events-auto'
          : 'opacity-0 group-hover:opacity-100 pointer-events-none group-hover:pointer-events-auto'
      }`}
    >
      {takenOver ? (
        <button
          type="button"
          onClick={onReturnToSandbox}
          className="flex items-center gap-2 rounded-card border border-primary/50 bg-primary/15 px-3 py-1.5 text-[12px] font-medium text-primary backdrop-blur-md shadow-floating transition-all duration-(--duration-fast) hover:bg-primary/25 hover:border-primary active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          aria-label="Return application to sandbox display"
        >
          <svg
            xmlns="http://www.w3.org/2000/svg"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="size-3.5 shrink-0"
            aria-hidden="true"
          >
            <path d="m15 18-6-6 6-6" />
          </svg>
          <span>Return to Sandbox</span>
        </button>
      ) : (
        <button
          type="button"
          onClick={onTakeOver}
          className="flex items-center gap-2 rounded-card border border-border/80 bg-card/90 px-3 py-1.5 text-[12px] font-medium text-foreground backdrop-blur-md shadow-floating transition-all duration-(--duration-fast) hover:bg-card hover:border-primary/50 hover:text-primary active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          aria-label="Take over control of computer"
        >
          <svg
            xmlns="http://www.w3.org/2000/svg"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="size-3.5 shrink-0 text-primary"
            aria-hidden="true"
          >
            <path d="M18 11V6a2 2 0 0 0-2-2v0a2 2 0 0 0-2 2v0" />
            <path d="M14 10V4a2 2 0 0 0-2-2v0a2 2 0 0 0-2 2v2" />
            <path d="M10 10.5V6a2 2 0 0 0-2-2v0a2 2 0 0 0-2 2v8" />
            <path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15" />
          </svg>
          <span>Take Over</span>
        </button>
      )}
    </div>
  );
}

