import { Icon } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import { useRef, useState } from 'react';
import { NewGlyph } from '../../../components/icons/index.js';
import { PopoverMenu, type MenuPosition } from '../../../components/menu/PopoverMenu.js';
import { ResourceCreateRows, type ResourceCreateActions } from '../../../components/menu/ResourceCreateRows.js';

const MENU_WIDTH = 248;

export function TaskResourceCreateMenu({ actions }: { actions: ResourceCreateActions }) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [target, setTarget] = useState<MenuPosition | null>(null);
  return <>
    <Tooltip content="New resource" hasHoverIndication={false}>
      <button ref={trigger} type="button" aria-label="New resource" aria-haspopup="menu" aria-expanded={target !== null}
        className="flex h-6 w-6 shrink-0 items-center justify-center rounded-sm border border-border bg-muted/60 text-muted-foreground outline-none interactive-surface hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        onClick={(event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          setTarget(target ? null : { x: rect.right - MENU_WIDTH, y: rect.bottom + 4 });
        }}>
        <Icon icon={NewGlyph} size="xsm" color="inherit" />
      </button>
    </Tooltip>
    <PopoverMenu target={target} width={MENU_WIDTH} ariaLabel="New resource" trigger={() => trigger.current} onDismiss={() => setTarget(null)}>
      <ResourceCreateRows actions={actions} select={(create) => { setTarget(null); create(); }} />
    </PopoverMenu>
  </>;
}
