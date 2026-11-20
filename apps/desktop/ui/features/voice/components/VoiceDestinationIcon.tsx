import { Icon } from '@astryxdesign/core/Icon';

import { BotAvatar } from '../../../components/BotAvatar.js';
import { FolderGlyph } from '../../../components/icons/index.js';
import type { CompanionDestination } from '../../../platform/tauri/companion.js';

export function destinationKind(choice?: CompanionDestination | null): 'new_bot' | 'bot' | 'project' {
  return choice?.kind ?? (choice?.id.startsWith('personal:') ? 'bot'
    : choice?.id.startsWith('project:') ? 'project' : 'new_bot');
}

/** A destination's mark stays independent of the voice status and coding agent. */
export function VoiceDestinationIcon({ choice, compact = false }: { choice?: CompanionDestination | null; compact?: boolean }): React.JSX.Element {
  return destinationKind(choice) === 'project'
    ? <Icon icon={FolderGlyph} size="sm" color="inherit" />
    : <BotAvatar preset={choice?.appearance ?? 'slate'} size={compact ? 'xs' : 'sm'} />;
}
