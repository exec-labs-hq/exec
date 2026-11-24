import { Icon } from '@astryxdesign/core/Icon';

import { SideDrawer } from '../../../components/SideDrawer.js';
import { XGlyph } from '../../../components/icons/index.js';
import type { LoopConfigurationProps } from '../model/loop-configuration.js';
import { LoopConfigurationForm } from './LoopConfigurationForm.js';

/** An accessible drawer that preserves the Loops home context beneath it. */
export function LoopConfigurationDrawer(props: LoopConfigurationProps): React.JSX.Element {
  return (
    <SideDrawer label={props.heading} maxWidth={620} initialFocus="input" onClose={props.onCancel}>
      {(close) => (
        <>
          <button type="button" aria-label="Close Loop configuration" className="absolute right-3 top-3 z-10 flex h-7 w-7 items-center justify-center rounded-sm text-muted-foreground outline-none transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground" onClick={close}><Icon icon={XGlyph} size="xsm" color="inherit" /></button>
          <LoopConfigurationForm {...props} presentation="drawer" onCancel={close} />
        </>
      )}
    </SideDrawer>
  );
}
