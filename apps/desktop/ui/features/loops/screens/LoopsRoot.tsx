import { useLoopsRootController } from '../hooks/useLoopsRootController.js';
import type { LoopsRootProps } from '../model/loops-root-props.js';
import { LoopsRootRoutes } from './LoopsRootRoutes.js';

/** Feature entry for Loops route orchestration. */
export function LoopsRoot(props: LoopsRootProps): React.JSX.Element {
  const controller = useLoopsRootController(props);
  return <LoopsRootRoutes {...props} controller={controller} />;
}
