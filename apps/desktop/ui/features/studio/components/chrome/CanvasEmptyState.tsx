import { Icon } from "@astryxdesign/core/Icon";
import { CanvasGlyph } from "../../../../components/icons/index.js";
import { ChromeButton } from "./ChromeButton.js";

/** The blank document's small starting point; canvas gestures remain available around it. */
export const CANVAS_STARTER_PROMPT = "Design a canvas for ";

export function CanvasEmptyState({ onOpen, onCompose }: { onOpen?: () => void; onCompose?: (prompt: string) => void }) {
  return (
    <section
      aria-label="Empty canvas"
      className="pointer-events-auto w-full min-w-0 max-w-68 rounded-card border border-border bg-canvas-panel p-4 shadow-canvas-panel"
    >
      <div className="flex items-center gap-2">
        <span aria-hidden="true" className="flex shrink-0 text-muted-foreground">
          <Icon icon={CanvasGlyph} size="sm" color="inherit" />
        </span>
        <h3 className="text-base font-semibold tracking-tight text-foreground">Start creating</h3>
      </div>
      <p className="mt-1 type-caption text-muted-foreground">Draw on the canvas or describe your idea in chat.</p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {onOpen && (
          <ChromeButton tone="primary" size="barText" className="px-3" tooltip="Open a saved canvas" onClick={onOpen}>
            Open Canvas
          </ChromeButton>
        )}
        {onCompose && (
          <ChromeButton size="barText" className="border border-border px-3 text-foreground interactive-surface" tooltip="Fill the prompt box with an example" onClick={() => onCompose(CANVAS_STARTER_PROMPT)}>
            Try a prompt
          </ChromeButton>
        )}
        <span className="inline-flex items-center gap-1.5 whitespace-nowrap type-hint normal-case tracking-normal text-muted-foreground">
          <kbd className="flex size-5 items-center justify-center rounded-sm border border-border bg-muted font-mono text-foreground">D</kbd>
          Draw freehand
        </span>
      </div>
    </section>
  );
}
