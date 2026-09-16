import { Icon } from '@astryxdesign/core/Icon';
import { MicGlyph, NewGlyph, ReasoningGlyph, RunGlyph } from '../../../../../components/icons/index.js';
import type { ExecPromptBoxController } from '../hooks/useExecPromptBoxController.js';

/** Docked workspace presentation for the shared prompt input. */
export function ExecPromptBoxDocked(controller: ExecPromptBoxController): React.JSX.Element {
  const { autoFocus, canSend, inputRef, modeLabel, placeholder, setText, submit, submitLabel, text } = controller;
  return (
    <form
      onSubmit={(event) => void submit(event)}
      className="flex w-full min-w-0 items-end gap-2 overflow-hidden border border-border-strong bg-card/90 shadow-inset-hairline backdrop-blur-xl transition-[border-color] duration-(--duration-medium) focus-within:border-border-strong rounded-t-dock border-b-0 px-3 py-2.5"
    >
      <button
        type="button"
        className="mb-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-border-strong text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground"
        aria-label="Add context"
      >
        <Icon icon={NewGlyph} size="sm" color="inherit" />
      </button>
      <textarea
        ref={inputRef}
        rows={1}
        value={text}
        autoFocus={autoFocus}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            void submit();
          }
        }}
        placeholder={placeholder}
        aria-label="Prompt"
        className="mb-0.5 block min-h-0 flex-1 resize-none bg-transparent px-1 py-1.5 text-[14px] leading-6 text-foreground outline-none placeholder:text-muted-foreground/70"
      />
      <div className="mb-0.5 flex shrink-0 items-center gap-2">
        <button
          type="button"
          className="hidden h-8 items-center gap-1.5 rounded-sm px-2 text-[12px] font-medium text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground sm:flex"
          aria-label="Reasoning mode"
        >
          <Icon icon={ReasoningGlyph} size="xsm" color="inherit" />
          <span>{modeLabel}</span>
        </button>
        <button
          type="button"
          className="flex h-8 w-8 items-center justify-center rounded-full bg-foreground text-background transition-transform duration-(--duration-fast) active:scale-95"
          aria-label="Voice input"
        >
          <Icon icon={MicGlyph} size="sm" color="inherit" />
        </button>
        <button
          type="submit"
          disabled={!canSend}
          className={
            'flex h-8 w-8 items-center justify-center rounded-full transition-[background,color,opacity,transform] duration-(--duration-fast) active:scale-95 ' +
            (canSend ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground/55')
          }
          aria-label={submitLabel}
        >
          <Icon icon={RunGlyph} size="sm" color="inherit" />
        </button>
      </div>
    </form>
  );
}
