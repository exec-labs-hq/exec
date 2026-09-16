import { Icon } from '@astryxdesign/core/Icon';
import { ChevronDownGlyph, NewGlyph, RunGlyph } from '../../../../../components/icons/index.js';
import type { ExecPromptBoxController } from '../hooks/useExecPromptBoxController.js';
import { ExecPromptRepositoryPicker } from './ExecPromptRepositoryPicker.js';

/** Compact Home presentation for the shared prompt input. */
export function ExecPromptBoxHome(controller: ExecPromptBoxController): React.JSX.Element {
  const {
    autoFocus,
    canSend,
    hasPrompt,
    inputRef,
    isSubmitDisabled,
    modeLabel,
    placeholder,
    showRepositorySelector,
    showSubmitButton,
    submit,
    submitLabel,
    text,
    setText,
  } = controller;

  return (
    <form
      onSubmit={(event) => void submit(event)}
      className="relative flex min-h-[116px] w-full min-w-0 flex-col rounded-pill border border-border-strong bg-card/90 px-5 py-4 shadow-inset-hairline backdrop-blur-xl transition-[border-color,box-shadow] duration-(--duration-medium) focus-within:border-border-strong"
    >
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
        className="type-caption block min-h-0 flex-1 resize-none bg-transparent p-0 text-foreground outline-none placeholder:text-muted-foreground/70"
      />
      <div className="mt-4 flex items-center gap-1.5">
        <button
          type="button"
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground"
          aria-label="Add context"
        >
          <Icon icon={NewGlyph} size="sm" color="inherit" />
        </button>
        {showRepositorySelector && <ExecPromptRepositoryPicker {...controller} />}
        <button
          type="button"
          className="ml-auto flex h-8 items-center gap-1.5 rounded-sm px-2.5 text-[13px] font-medium text-foreground transition-colors duration-(--duration-fast) hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
          aria-label="Model"
        >
          <span>{modeLabel}</span>
          <Icon icon={ChevronDownGlyph} size="xsm" color="secondary" />
        </button>
        {showSubmitButton && (
          <button
            type="submit"
            disabled={!hasPrompt}
            aria-disabled={isSubmitDisabled || undefined}
            className={
              'flex h-8 items-center gap-1.5 rounded-sm px-3 text-[12.5px] font-medium transition-[background,color,opacity,transform] duration-(--duration-fast) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70 active:scale-[0.98] ' +
              (canSend ? 'bg-primary text-primary-foreground hover:bg-primary/90' : 'bg-muted text-muted-foreground/55')
            }
            aria-label={submitLabel}
          >
            <span>{submitLabel}</span>
            <Icon icon={RunGlyph} size="xsm" color="inherit" />
          </button>
        )}
      </div>
    </form>
  );
}
