import type { ReactNode } from 'react';

import { CadenceProvider } from '../../../features/plans/public.js';
import { useOrganization } from '../../../organization/index.js';

/** Binds the final Plan runtime to the active organization after its gate. */
export function OrganizationCadenceProvider({ children }: { children: ReactNode }): React.JSX.Element {
  const { active } = useOrganization();
  return <CadenceProvider organizationId={active?.id ?? null}>{children}</CadenceProvider>;
}
