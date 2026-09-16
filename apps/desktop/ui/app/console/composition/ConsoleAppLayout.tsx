import type { ComponentProps } from 'react';

import { ActivePlanWorkProvider } from '../../../features/plans/public.js';
import type { ConsoleTitleBar } from '../shell/ConsoleTitleBar.js';
import { ConsoleMainRegion } from './ConsoleMainRegion.js';
import { ConsoleRightPanelRegion } from './ConsoleRightPanelRegion.js';
import { ConsoleShellRegion } from './ConsoleShellRegion.js';
import type { ConsoleCompositionPorts } from './model/ports.js';

interface ConsoleAppLayoutProps {
  onTitleBarDoubleClick: ComponentProps<typeof ConsoleTitleBar>['onDoubleClick'];
  onTitleBarMouseDown: ComponentProps<typeof ConsoleTitleBar>['onMouseDown'];
  ports: ConsoleCompositionPorts;
}

/** Final Console layout composition. State stays in the supplied feature ports. */
export function ConsoleAppLayout({ onTitleBarDoubleClick, onTitleBarMouseDown, ports }: ConsoleAppLayoutProps): React.JSX.Element {
  return (
    <ActivePlanWorkProvider value={ports.conversation.planWorkContext}>
      <ConsoleShellRegion
        ports={ports}
        onTitleBarDoubleClick={onTitleBarDoubleClick}
        onTitleBarMouseDown={onTitleBarMouseDown}
      />
      <ConsoleMainRegion ports={ports} />
      <ConsoleRightPanelRegion ports={ports} />
    </ActivePlanWorkProvider>
  );
}
