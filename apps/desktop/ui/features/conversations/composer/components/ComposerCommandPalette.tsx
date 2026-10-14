import { PickerMenuSkeleton } from '../../../../components/skeletons/index.js';
import type { HarnessCommand } from '../../../../../../../packages/core/src/harness-host/protocol.js';

interface ComposerCommandPaletteProps {
  commandIndex: number;
  commands: readonly HarnessCommand[];
  commandsLoading: boolean;
  harnessName: string | null;
  isPassThroughMode: boolean;
  onCommandIndexChange: (index: number) => void;
  onSelectCommand: (command: HarnessCommand) => void;
  visibleCommands: readonly HarnessCommand[];
}

/** View-only slash-command results, including loading and pass-through states. */
export function ComposerCommandPalette({
  commandIndex,
  commands,
  commandsLoading,
  harnessName,
  isPassThroughMode,
  onCommandIndexChange,
  onSelectCommand,
  visibleCommands,
}: ComposerCommandPaletteProps) {
  return (
    <div className="absolute bottom-[calc(100%+8px)] left-0 right-0 max-h-64 overflow-y-auto rounded-card border border-border-strong bg-card">
      {isPassThroughMode ? (
        <div className="px-3 py-2.5">
          <p className="type-caption text-foreground">
            Type your command and press Enter
          </p>
          <p className="mt-1 type-caption text-muted-foreground">
            {harnessName ?? 'The agent'} will interpret it directly.
          </p>
        </div>
      ) : commandsLoading ? (
        <div className="p-1">
          <PickerMenuSkeleton count={3} />
        </div>
      ) : visibleCommands.length > 0 ? (
        <div role="listbox" aria-label="Commands">
          {visibleCommands.slice(0, 12).map((command, index) => (
            <button
              key={command.id}
              type="button"
              role="option"
              aria-selected={index === commandIndex}
              onMouseDown={(event) => event.preventDefault()}
              onMouseEnter={() => onCommandIndexChange(index)}
              onClick={() => onSelectCommand(command)}
              className={
                'flex w-full items-center gap-3 px-3 py-2 text-left transition-colors duration-(--duration-fast) ' +
                (index === commandIndex ? 'bg-muted' : 'interactive-surface')
              }
            >
              <span className="font-mono text-[12px] text-foreground">{command.slash}</span>
              <span className="min-w-0 flex-1 truncate type-caption text-muted-foreground">
                {command.description ?? command.title}
              </span>
              {command.argumentHint && (
                <span className="shrink-0 font-mono text-[11px] text-muted-foreground/70">
                  {command.argumentHint}
                </span>
              )}
            </button>
          ))}
        </div>
      ) : commands.length === 0 ? (
        <div className="p-1">
          <PickerMenuSkeleton count={3} />
        </div>
      ) : (
        <div className="px-3 py-2.5">
          <p className="type-caption text-muted-foreground">No matching commands</p>
        </div>
      )}
    </div>
  );
}
