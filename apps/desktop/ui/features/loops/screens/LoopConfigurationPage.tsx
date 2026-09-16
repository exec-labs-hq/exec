import type { LoopConfigurationProps } from '../model/loop-configuration.js';
import { LoopConfigurationForm } from '../components/LoopConfigurationForm.js';
import { LoopsScreen } from '../components/LoopSurfaceLayout.js';

/** Full-page configuration presentation, with the drawer kept as a separate owner. */
export function LoopConfigurationPage(
  props: LoopConfigurationProps & { presentation?: 'page' | 'drawer' },
): React.JSX.Element {
  const presentation = props.presentation ?? 'page';
  const form = <LoopConfigurationForm {...props} presentation={presentation} />;
  return presentation === 'drawer' ? form : <LoopsScreen>{form}</LoopsScreen>;
}
