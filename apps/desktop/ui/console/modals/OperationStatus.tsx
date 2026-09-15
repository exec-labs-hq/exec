import { useEffect, useState } from 'react';
import { VStack } from '@astryxdesign/core/Layout';
import { errorMessage, type OperationSnapshot } from '../../shared/operations.js';

export function OperationStatus({ operation }: { operation: OperationSnapshot }): React.JSX.Element {
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => tick((value) => value + 1), 1_000);
    return () => window.clearInterval(timer);
  }, []);
  const elapsedSeconds = Math.max(0, Math.floor((Date.now() - operation.startedAtMs) / 1_000));
  const elapsed = elapsedSeconds < 60
    ? `${elapsedSeconds}s`
    : `${Math.floor(elapsedSeconds / 60)}m ${elapsedSeconds % 60}s`;
  const determinate = typeof operation.percent === 'number';
  const failed = operation.state === 'failed' || operation.state === 'timed_out';
  const message = failed
    ? errorMessage(operation.terminalError, "Couldn't complete this operation. Try again.")
    : operation.message;

  return (
    <VStack gap={2}>
      <div className="flex items-center justify-between gap-3 text-[12px]">
        <strong className="font-medium text-foreground">{message}</strong>
        <span className="shrink-0 text-muted-foreground">Elapsed {elapsed}</span>
      </div>
      <div
        className="h-1 overflow-hidden rounded-full bg-muted"
        role="progressbar"
        aria-label={message}
        aria-valuenow={determinate ? operation.percent : undefined}
      >
        <div
          className={`h-full rounded-full bg-primary transition-[width] duration-(--duration-medium) ${determinate ? '' : 'w-1/3 animate-pulse'}`}
          style={determinate ? { width: `${operation.percent}%` } : undefined}
        />
      </div>
      <span className="text-[11px] capitalize text-muted-foreground" aria-live="polite">
        {operation.phase.replaceAll('_', ' ')}
      </span>
      {operation.terminalError && (
        <div role="alert" className="rounded-sm border border-destructive/30 bg-destructive/5 px-3 py-2 text-[12px] text-foreground">
          {errorMessage(operation.terminalError)}
          {(operation.terminalError.requestId || operation.terminalError.operationId) && (
            <span className="ml-2 text-muted-foreground">
              Request {(operation.terminalError.requestId ?? operation.terminalError.operationId)?.slice(0, 8)}
            </span>
          )}
        </div>
      )}
    </VStack>
  );
}
