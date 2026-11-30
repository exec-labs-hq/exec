import type { PracticeKey } from '../../model/voice-keys.js';

/** The bottom row of a Mac keyboard, left to right. `code` is null for keys onboarding never asks for. */
const ROW: ReadonlyArray<{ id: string; symbol: string; name: string; code: string | null; grow: number }> = [
  { id: 'fn', symbol: '', name: 'fn', code: null, grow: 1 },
  { id: 'cl', symbol: '⌃', name: 'control', code: 'ControlLeft', grow: 1 },
  { id: 'ol', symbol: '⌥', name: 'option', code: 'AltLeft', grow: 1 },
  { id: 'ml', symbol: '⌘', name: 'command', code: 'MetaLeft', grow: 1.3 },
  { id: 'space', symbol: '', name: '', code: null, grow: 3 },
  { id: 'mr', symbol: '⌘', name: 'command', code: 'MetaRight', grow: 1.3 },
  { id: 'or', symbol: '⌥', name: 'option', code: 'AltRight', grow: 1 },
  { id: 'cr', symbol: '⌃', name: 'control', code: 'ControlRight', grow: 1 },
];

export interface KeyboardSceneProps {
  /** The keys a step asks for. They are outlined until pressed. */
  targets: readonly PracticeKey[];
  /** Modifier codes held right now. */
  pressed: ReadonlySet<string>;
}

/** A keyboard's bottom row that follows the person's hands: the asked-for keys outlined, held keys lit. */
export function KeyboardScene({ targets, pressed }: KeyboardSceneProps): React.JSX.Element {
  const wanted = new Set<string>(targets.map((key) => key.code));
  return (
    <div aria-hidden="true" data-testid="practice-keyboard" className="flex w-full max-w-[520px] select-none gap-1 rounded-card border border-border bg-card/60 p-1 shadow-inset-hairline">
      {ROW.map((key) => {
        const isDown = key.code !== null && pressed.has(key.code);
        const isTarget = key.code !== null && wanted.has(key.code);
        const tone = isDown
          ? 'translate-y-px border-(--composer-focus-border) bg-foreground text-background shadow-control'
          : isTarget
            ? 'border-border-strong bg-accent text-foreground'
            : 'border-border bg-control text-muted-foreground';
        return (
          <span
            key={key.id}
            data-key={key.code ?? undefined}
            data-pressed={isDown}
            style={{ flexGrow: key.grow }}
            className={`flex h-9 min-w-0 basis-0 flex-col justify-between rounded-sm border px-1 py-0.5 type-micro transition-[background-color,border-color,color,transform] duration-(--duration-fast) motion-reduce:transition-none ${tone}`}
          >
            <span className="text-right">{key.symbol}</span>
            <span className="truncate">{key.name}</span>
          </span>
        );
      })}
    </div>
  );
}
