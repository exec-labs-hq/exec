/** Quiet corner marker on the account trigger while an app update is waiting. Pair it with an accessible label. */
export function UpdateDot(): React.JSX.Element {
  return (
    <span
      aria-hidden="true"
      data-testid="account-update-dot"
      className="pointer-events-none absolute right-0 top-0 size-2 rounded-pill border border-background bg-primary"
    />
  );
}
