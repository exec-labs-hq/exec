import type { ComponentProps } from 'react';

import { SidebarHost as Sidebar } from '../../../features/navigation/public.js';

type SidebarProps = ComponentProps<typeof Sidebar>;

export interface ConsoleSidebarRegionProps {
  sidebar: SidebarProps;
}

/** The fixed command rail. Sidebar continues to own its own semantic aside. */
export function ConsoleSidebarRegion({ sidebar }: ConsoleSidebarRegionProps): React.JSX.Element {
  return (
    /* Column 1 - the command rail (Sidebar renders its own <aside>). */
    <Sidebar {...sidebar} />
  );
}
