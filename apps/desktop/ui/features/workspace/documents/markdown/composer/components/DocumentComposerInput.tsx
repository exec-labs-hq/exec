import { Icon } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';

import { SendGlyph, StopGlyph } from '../../../../../../components/icons/index.js';

/** The document instruction input and its Send or Stop control. */
export function DocumentComposerInput({
  canStop,
  canSubmit,
  controlsExpanded,
  documentTitle,
  inputDisabled,
  onStop,
  onSubmit,
  placeholder,
  text,
  textareaRef,
  onTextChange,
}: {
  canStop: boolean;
  canSubmit: boolean;
  controlsExpanded: boolean;
  documentTitle: string;
  inputDisabled: boolean;
  onStop: () => void;
  onSubmit: () => void;
  placeholder: string;
  text: string;
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  onTextChange: (text: string) => void;
}): React.JSX.Element {
  return (
    <>
      <textarea
        ref={textareaRef}
        rows={1}
        value={text}
        disabled={inputDisabled}
        aria-label={`Ask an agent to edit ${documentTitle}`}
        placeholder={placeholder}
        onChange={(event) => onTextChange(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
          event.preventDefault();
          onSubmit();
        }}
        className={
          'block w-full resize-none bg-transparent pt-3.5 type-prompt text-foreground outline-none ' +
          'placeholder:text-muted-foreground/70 disabled:cursor-default disabled:text-muted-foreground ' +
          'transition-[height] duration-(--duration-medium) ease-emphasized ' +
          (controlsExpanded ? 'pl-4 pr-12' : 'px-4')
        }
      />
      <div className={'absolute bottom-3 right-4 z-10 grid overflow-hidden transition-[grid-template-rows,opacity] duration-(--duration-medium) ease-emphasized ' + (controlsExpanded ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0')}>
        <div className="min-h-0 overflow-hidden">
          {canStop ? <Tooltip content="Stop and restore" hasHoverIndication={false}>
            <button type="button" aria-label="Stop the agent" onClick={onStop} className="flex h-8 items-center justify-center rounded-sm bg-muted px-2 type-button text-foreground transition-[opacity,transform] duration-(--duration-fast) interactive-surface active:scale-95"><Icon icon={StopGlyph} size="sm" color="inherit" /></button>
          </Tooltip> : <Tooltip content="Send to the agent" hasHoverIndication={false}>
            <button type="submit" aria-label="Send to the agent" disabled={!canSubmit} className="flex h-8 w-8 items-center justify-center rounded-sm bg-agent text-foreground shadow-control transition-[opacity,transform] duration-(--duration-fast) enabled:hover:brightness-110 enabled:active:scale-95 disabled:bg-muted disabled:text-muted-foreground"><Icon icon={SendGlyph} size="sm" color="inherit" /></button>
          </Tooltip>}
        </div>
      </div>
    </>
  );
}
