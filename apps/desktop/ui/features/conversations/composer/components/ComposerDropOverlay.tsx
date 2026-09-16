interface ComposerDropOverlayProps {
  active: boolean;
}

/** View-only drop target feedback, kept non-interactive over the prompt form. */
export function ComposerDropOverlay({ active }: ComposerDropOverlayProps) {
  if (!active) return null;

  return (
    <div className="pointer-events-none absolute inset-0 z-10 grid place-items-center rounded-[inherit] border border-dashed border-primary/40 bg-primary/[0.04] backdrop-blur-[1px]">
      <p className="rounded-sm border border-border bg-card px-2.5 py-1 text-[12px] font-medium text-foreground">Drop file to attach as path</p>
    </div>
  );
}
