import { AnimatedExecWordmark } from "../features/home/components/AnimatedExecWordmark.js";

export interface ExecWordmarkProps {
  className?: string;
}

/** The canonical compact Exec wordmark shared across product entry surfaces. */
export function ExecWordmark({
  className = "",
}: ExecWordmarkProps): React.JSX.Element {
  return <AnimatedExecWordmark className={className} />;
}
