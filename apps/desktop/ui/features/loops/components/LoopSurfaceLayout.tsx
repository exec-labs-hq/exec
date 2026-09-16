/** Shared page geometry for every Loops destination. */
export const COLUMN = 'mx-auto w-full max-w-[920px] px-6';
export const NARROW_COLUMN = 'mx-auto w-full max-w-[680px] px-6';

export function LoopsScreen({ children }: { children: React.ReactNode }): React.JSX.Element {
  return (
    <div className="h-full min-h-0 overflow-auto bg-background">
      <div className="flex min-h-full flex-col pb-12 pt-7">{children}</div>
    </div>
  );
}

export function LoopsHeader({
  eyebrow,
  title,
  subtitle,
}: {
  eyebrow?: React.ReactNode;
  title: React.ReactNode;
  subtitle?: React.ReactNode;
}): React.JSX.Element {
  return (
    <header className="mb-4">
      {eyebrow && (
        <div className="mb-1 flex min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground">
          {eyebrow}
        </div>
      )}
      <h1 className="text-[22px] font-semibold leading-tight tracking-[-0.02em] text-foreground">
        {title}
      </h1>
      {subtitle && <p className="mt-1 text-[12.5px] text-muted-foreground">{subtitle}</p>}
    </header>
  );
}

export function Toolbar({ children }: { children: React.ReactNode }): React.JSX.Element {
  return <div className="mb-3 flex flex-wrap items-center gap-x-2.5 gap-y-1.5">{children}</div>;
}
