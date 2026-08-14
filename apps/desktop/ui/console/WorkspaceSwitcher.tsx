// WorkspaceSwitcher - compact Work/Code toggle for the left rail.

export type WorkspaceMode = 'work' | 'code';

interface WorkspaceModeOption {
  mode: WorkspaceMode;
  label: string;
}

const WORKSPACE_MODES: readonly WorkspaceModeOption[] = [
  { mode: 'code', label: 'code' },
  { mode: 'work', label: 'work' },
];

const PIXEL_GLYPHS: Readonly<Record<string, readonly string[]>> = {
  c: ['00000', '00000', '01111', '10000', '10000', '10000', '01111'],
  d: ['00001', '00001', '01101', '10011', '10001', '10011', '01101'],
  e: ['00000', '00000', '01110', '10001', '11111', '10000', '01111'],
  k: ['10000', '10000', '10010', '10100', '11000', '10100', '10010'],
  o: ['00000', '00000', '01110', '10001', '10001', '10001', '01110'],
  r: ['00000', '00000', '10110', '11001', '10000', '10000', '10000'],
  w: ['00000', '00000', '10001', '10101', '10101', '11111', '01010'],
};

function PixelLabel({ label }: { label: string }): React.JSX.Element {
  const glyphs = [...label].map((letter) => PIXEL_GLYPHS[letter] ?? []);
  const width = glyphs.length * 6 - 1;

  return (
    <svg aria-hidden="true" viewBox={`0 0 ${width} 7`} className="h-2.5 w-auto" shapeRendering="crispEdges">
      {glyphs.flatMap((glyph, glyphIndex) =>
        glyph.flatMap((row, y) =>
          [...row].map((pixel, x) =>
            pixel === '1' ? <rect key={`${glyphIndex}-${x}-${y}`} x={glyphIndex * 6 + x} y={y} width="1" height="1" fill="currentColor" /> : null,
          ),
        ),
      )}
    </svg>
  );
}

export interface WorkspaceSwitcherProps {
  mode: WorkspaceMode;
  onChange: (mode: WorkspaceMode) => void;
}

export function WorkspaceSwitcher({ mode, onChange }: WorkspaceSwitcherProps): React.JSX.Element {
  return (
    <div
      role="group"
      aria-label="Workspace mode"
      className="flex h-7 min-w-0 flex-1 items-center gap-0.5 rounded-sm bg-muted p-0.5"
    >
      {WORKSPACE_MODES.map((option) => {
        const selected = option.mode === mode;
        return (
          <button
            key={option.mode}
            type="button"
            aria-label={option.label}
            aria-pressed={selected}
            onClick={() => onChange(option.mode)}
            className={
              'flex h-6 min-w-0 flex-1 items-center justify-center rounded-sm px-2 outline-none ' +
              'transition-colors duration-(--duration-fast) focus-visible:ring-2 focus-visible:ring-ring ' +
              (selected
                ? 'bg-accent text-foreground ring-1 ring-inset ring-border-strong'
                : 'text-muted-foreground hover:text-foreground')
            }
          >
            <PixelLabel label={option.label} />
          </button>
        );
      })}
    </div>
  );
}
