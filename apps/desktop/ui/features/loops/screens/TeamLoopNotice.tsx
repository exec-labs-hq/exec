import { Button } from '@astryxdesign/core/Button';
import type { ReactNode } from 'react';

/** A quiet notice inside the team scope, using the same measure as the rows. */
export function TeamLoopNotice({
  title,
  detail,
  action,
}: {
  title: string;
  detail: string;
  action?: ReactNode;
}): React.JSX.Element {
  return (
    <div className="flex flex-1 flex-col items-center justify-center rounded-card border border-border bg-card/40 px-3.5 py-8 text-center">
      <p className="text-[12.5px] text-foreground">{title}</p>
      <p className="mx-auto mt-1 max-w-[380px] text-[11.5px] leading-relaxed text-muted-foreground">
        {detail}
      </p>
      {action && <div className="mt-3 flex justify-center">{action}</div>}
    </div>
  );
}

export function RetryTeamLoopsButton({ onRetry }: { onRetry: () => void }): React.JSX.Element {
  return <Button label="Try again" variant="secondary" size="sm" onClick={onRetry} />;
}
