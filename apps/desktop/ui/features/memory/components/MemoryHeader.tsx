import { Icon } from '@astryxdesign/core/Icon';
import {
  MemoryGlyph,
  SettingsGlyph,
} from '../../../components/icons/index.js';
import {
  SettingsButton,
} from '../../settings/public.js';
export interface MemoryHeaderProps {
  onOpenSources: () => void;
}

export function MemoryHeader({
  onOpenSources,
}: MemoryHeaderProps): React.JSX.Element {
  return (
    <header className="relative flex flex-col items-start gap-2 pb-2 text-left">
      <div className="flex items-center gap-2.5">
        <div className="flex size-9 shrink-0 items-center justify-center rounded-sm border border-primary/20 bg-primary/10 text-primary">
          <Icon icon={MemoryGlyph} size="md" color="inherit" />
        </div>
        <h1 className="text-2xl font-semibold tracking-tight text-foreground">Memory</h1>
      </div>
      <p className="type-caption text-muted-foreground">Lessons your coding agents can use.</p>

      <div className="absolute right-0 top-1 max-[420px]:static max-[420px]:mt-1">
        <SettingsButton label="Sources" onClick={onOpenSources} icon={SettingsGlyph} variant="quiet" />
      </div>
    </header>
  );
}
