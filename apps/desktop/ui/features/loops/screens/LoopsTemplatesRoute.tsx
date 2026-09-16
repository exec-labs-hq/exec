import { LoopTemplatesPage } from './LoopTemplatesPage.js';
import { LoopsNotice } from '../components/LoopsNotice.js';
import type { LoopsRootController } from '../hooks/useLoopsRootController.js';

/** The template-shelf route and its shared recovery notice. */
export function LoopsTemplatesRoute({
  controller,
  onNavigate,
}: {
  controller: LoopsRootController;
  onNavigate: (route: string) => void;
}): React.JSX.Element {
  return (
    <>
      <LoopTemplatesPage
        onUseTemplate={controller.startFromTemplate}
        onBack={() => onNavigate('loops')}
      />
      <LoopsNotice text={controller.notice ?? controller.error} onDismiss={controller.dismiss} />
    </>
  );
}
