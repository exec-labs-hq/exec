import { useExecPromptBoxController } from '../hooks/useExecPromptBoxController.js';
import type { ExecPromptBoxProps } from '../model.js';
import { ExecPromptBoxDocked } from './ExecPromptBoxDocked.js';
import { ExecPromptBoxHome } from './ExecPromptBoxHome.js';

/** Shared prompt input with controlled and uncontrolled text support. */
export function ExecPromptBox(props: ExecPromptBoxProps): React.JSX.Element {
  const controller = useExecPromptBoxController(props);
  return controller.compact
    ? <ExecPromptBoxHome {...controller} />
    : <ExecPromptBoxDocked {...controller} />;
}
