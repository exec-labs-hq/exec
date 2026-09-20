import { Button } from '@astryxdesign/core/Button';

export function PlanEditorFailure({
  message,
  onRetry,
}: {
  message: string;
  onRetry: () => void;
}): React.JSX.Element {
  return (
    <div className="grid h-full place-items-center px-6">
      <div className="flex max-w-[320px] flex-col items-center gap-3 text-center">
        <p className="type-caption text-muted-foreground">{message}</p>
        <Button label="Try again" variant="secondary" size="sm" onClick={onRetry} />
      </div>
    </div>
  );
}
