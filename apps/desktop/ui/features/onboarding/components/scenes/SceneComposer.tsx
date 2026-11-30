import { useLayoutEffect, useRef } from 'react';

import { ComposerInput, composerFormClassName } from '../../../conversations/composer/public.js';

const noop = (): void => undefined;
const VOICE = { live: false, onToggle: noop, labels: { talk: 'Talk to Exec', end: 'End call' } };

export interface SceneComposerProps {
  text: string;
  layout: 'home' | 'docked';
  editable?: boolean;
  placeholder?: string;
  ariaLabel?: string;
  onTextChange?: (value: string) => void;
  showActions?: boolean;
  active?: boolean;
}

/** The real prompt composer, inert in tour pictures and interactive on the dictation step. */
export function SceneComposer({
  text,
  layout,
  editable = false,
  placeholder = 'Ask anything',
  ariaLabel,
  onTextChange = noop,
  showActions = true,
  active = false,
}: SceneComposerProps): React.JSX.Element {
  const inputRef = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    const minHeight = layout === 'home' ? 48 : 34;
    const maxHeight = layout === 'home' ? 168 : 108;
    const prevHeight = input.style.height;
    input.style.transition = 'none';
    input.style.height = '0px';
    const scrollHeight = input.scrollHeight;
    const nextHeight = Math.max(minHeight, Math.min(scrollHeight, maxHeight));
    if (prevHeight && prevHeight !== `${nextHeight}px`) {
      input.style.height = prevHeight;
      void input.offsetHeight;
    }
    input.style.transition = '';
    input.style.height = `${nextHeight}px`;
    input.style.overflowY = scrollHeight > maxHeight ? 'auto' : 'hidden';
    if (scrollHeight > maxHeight) {
      input.scrollTop = scrollHeight;
    }
  }, [layout, text]);
  return (
    <form
      aria-label={ariaLabel}
      className={`${composerFormClassName({ layout, expanded: true, dragOver: false, compact: layout === 'docked' })} motion-reduce:transition-none ${layout === 'home' ? 'min-h-[84px] pt-3 pb-3' : ''} ${
        active ? `border-(--composer-focus-border) ${layout === 'home' ? 'shadow-home-composer-focus' : ''}` : ''
      }`}
      onSubmit={(event) => event.preventDefault()}
    >
      {showActions ? (
        <ComposerInput
          activeConversationId={null}
          compact={layout === 'docked'}
          controlsExpanded
          disabled={false}
          hasPrompt={text !== ''}
          hasTerminalDestination={false}
          harnessName="Antigravity"
          placeholder={placeholder}
          inputRef={inputRef}
          isStopping={false}
          isWorking={false}
          layout={layout}
          voice={VOICE}
          onInterrupt={() => Promise.resolve()}
          onKeyDown={noop}
          onPaste={noop}
          onTextChange={editable ? onTextChange : noop}
          preparing={false}
          submitting={false}
          terminalAgentName={null}
          terminalDestinationTitle={null}
          text={text}
        />
      ) : (
        <textarea
          ref={inputRef}
          rows={1}
          value={text}
          readOnly={!editable}
          tabIndex={editable ? undefined : -1}
          onChange={(event) => { if (editable) onTextChange(event.target.value); }}
          placeholder={placeholder}
          aria-label={ariaLabel ?? placeholder}
          className={
            'block w-full resize-none bg-transparent text-foreground outline-none placeholder:text-muted-foreground transition-[height] duration-(--duration-medium) ease-emphasized motion-reduce:transition-none ' +
            (layout === 'docked' ? 'type-caption px-3 py-1.5' : 'type-prompt pr-3 py-1')
          }
        />
      )}
    </form>
  );
}
