import type { SkillInstallation } from '../../../orchestration/public.js';
import { SettingsStatus } from '../../primitives/public.js';
import { skillDestinationLabel } from '../model/skills.js';

/** Publication status of one bundled product skill. */
export function SkillInstallationStatus({ installs }: { installs: SkillInstallation[] }): React.JSX.Element {
  if (installs.length === 0) return <SettingsStatus label="Not published" tone="neutral" />;
  const conflict = installs.find((install) => install.state === 'conflict');
  if (conflict) return <SettingsStatus label={`Left unchanged in ${skillDestinationLabel(conflict.destination)}`} tone="attention" />;
  const installed = installs.filter((install) => install.state === 'installed');
  if (installed.length > 0) {
    return <SettingsStatus label={`Installed for ${installed.map((item) => skillDestinationLabel(item.destination)).join(' and ')}`} tone="success" />;
  }
  return <SettingsStatus label="Unavailable" tone="danger" />;
}
