import { LaptopGlyph } from '../../../components/icons/index.js';
import { LOCAL_HOST_ID, useSshHosts } from '../../../entities/ssh-host/public.js';
import { SettingsStatus } from '../../settings/primitives/public.js';
import { hostStatePresentation, resolveHostId } from '../model/presentation.js';

export interface HostStatusBadgeProps {
  hostId: string | null | undefined;
  showLocal?: boolean;
}

export function HostStatusBadge({
  hostId,
  showLocal = false,
}: HostStatusBadgeProps): React.JSX.Element | null {
  const { hostById } = useSshHosts();
  const resolvedId = resolveHostId(hostId);

  if (resolvedId === LOCAL_HOST_ID) {
    if (!showLocal) return null;
    return <SettingsStatus label="This Mac" tone="neutral" icon={LaptopGlyph} />;
  }

  const host = hostById(resolvedId);
  const name = host?.label || (host ? `${host.username}@${host.hostname}` : 'SSH host');
  const presentation = hostStatePresentation(host?.state);
  const label = presentation.online ? name : `${name} - Offline`;

  return <SettingsStatus label={label} tone={presentation.tone} icon={LaptopGlyph} />;
}
