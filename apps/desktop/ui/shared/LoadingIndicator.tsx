import { Spinner, type SpinnerShade, type SpinnerSize } from '@astryxdesign/core/Spinner';

/**
 * The shared presentation for an indeterminate wait.
 *
 * Request ownership deliberately remains with the calling component.
 * This component owns only the visual and accessible Spinner contract, so it
 * cannot introduce a second timeout, retry, or loading state.
 */
export function LoadingIndicator({
  label,
  size = 'sm',
  shade = 'subtle',
  visuallyHidden = false,
  className,
  labelClassName,
}: {
  /** Specific resource or action announced by the Spinner status role. */
  label: string;
  size?: SpinnerSize;
  shade?: SpinnerShade;
  /** Hide duplicate visual copy when the surrounding control already names the action. */
  visuallyHidden?: boolean;
  className?: string;
  labelClassName?: string;
}): React.JSX.Element {
  return (
    <span className={`inline-flex items-center gap-2 ${className ?? ''}`.trim()}>
      <Spinner size={size} shade={shade} aria-label={label} />
      {!visuallyHidden && (
        <span aria-hidden="true" className={labelClassName}>{label}</span>
      )}
    </span>
  );
}
