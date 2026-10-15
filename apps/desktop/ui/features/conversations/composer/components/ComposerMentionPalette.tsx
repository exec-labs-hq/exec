import { Icon } from '@astryxdesign/core/Icon';

import type { ComposerMentionPaletteState } from '../hooks/useComposerMentions.js';
import { CONTEXT_GLYPHS } from './composer-context-glyphs.js';

/** View-only `@` results, shaped like the slash palette above the input. */
export function ComposerMentionPalette({ options, truncated, index, onIndexChange, onSelect }: ComposerMentionPaletteState) {
  return (
    <div className="absolute bottom-[calc(100%+8px)] left-0 right-0 max-h-64 overflow-y-auto rounded-card border border-border-strong bg-card shadow-floating">
      {options.length > 0 ? (
        <div role="listbox" aria-label="Layers">
          {options.map((option, position) => (
            <button
              key={option.id}
              type="button"
              role="option"
              aria-selected={position === index}
              title={option.detail}
              onMouseDown={(event) => event.preventDefault()}
              onMouseEnter={() => onIndexChange(position)}
              onClick={() => onSelect(option)}
              className={
                'flex h-8 w-full items-center gap-2 px-3 text-left transition-colors duration-(--duration-fast) ' +
                (position === index ? 'bg-muted' : 'interactive-surface')
              }
            >
              <span aria-hidden="true" className="grid h-3.5 w-3.5 shrink-0 place-items-center text-icon-secondary">
                <Icon icon={CONTEXT_GLYPHS[option.glyph]} size="xsm" color="inherit" />
              </span>
              <span className="min-w-0 flex-1 truncate type-caption text-foreground">{option.label}</span>
            </button>
          ))}
        </div>
      ) : (
        <p className="px-3 py-2.5 type-caption text-muted-foreground">No matching layers</p>
      )}
      {truncated && <p className="border-t border-border px-3 py-1.5 type-caption text-muted-foreground">Keep typing to narrow the search</p>}
    </div>
  );
}
