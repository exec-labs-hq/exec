import { ProfileAvatar } from '../../../components/ProfileAvatar.js';
import { HarnessIcon } from '../../agents/public.js';
import { formatMemoryAgentName } from '../model/agent-name.js';
import type { MemoryActor as MemoryActorValue } from '../model/types.js';

export interface MemoryActorProps {
  actor: MemoryActorValue;
  prefix?: string;
  label?: string;
  className?: string;
  userImageUrl?: string | null;
}

export function memoryActorName(actor: MemoryActorValue): string {
  if (actor.kind === 'user') return 'You';
  return formatMemoryAgentName(actor.harness_id);
}

export function MemoryActor({
  actor,
  prefix = 'Added by',
  label,
  className = '',
  userImageUrl,
}: MemoryActorProps): React.JSX.Element {
  const name = memoryActorName(actor);
  return (
    <span className={`inline-flex min-w-0 items-center gap-1.5 type-hint normal-case tracking-normal text-muted-foreground ${className}`}>
      {actor.kind === 'agent' ? (
        <HarnessIcon harnessId={actor.harness_id || 'agent'} label="" size="sm" />
      ) : (
        <ProfileAvatar url={userImageUrl} name={name} size="sm" />
      )}
      <span className={`truncate ${label ? 'type-caption text-foreground' : ''}`}>
        {label ?? `${prefix ? `${prefix} ` : ''}${name}`}
      </span>
    </span>
  );
}
