/**
 * Composer — the workspace's text-first request box.
 * A large auto-growing textarea over a toolbar: model picker + inert scope
 * affordances on the left, attach/voice/send on the right. It is the default
 * input for the live workspace; the voice toggle hands off to VoiceCluster.
 * How it fits: HubApp renders this in the docked anchor and passes onSubmitText
 * (→ sendText) and onEnterVoice (→ wake); this owns only the draft text.
 */
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { ReasoningGlyph, RunGlyph, VoiceModeGlyph } from '../icons.js';

export interface ComposerProps {
  onSubmitText: (text: string) => void | Promise<void>;
  /** Switch to the voice panel (VoiceCluster). */
  onEnterVoice: () => void;
}

/** Ghost toolbar button used for the secondary scope affordances. */
const toolBtn =
  'flex h-7 items-center gap-1.5 rounded-lg px-1.5 text-muted-foreground outline-none ' +
  'transition-[background,color] duration-(--duration-fast) hover:bg-white/[0.06] hover:text-foreground ' +
  'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-agent';

export function Composer({ onSubmitText, onEnterVoice }: ComposerProps): React.JSX.Element {
  const [text, setText] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  // Auto-grow the textarea within a bounded range so the workspace stays visible.
  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.style.height = '0px';
    const cap = Math.min(220, window.innerHeight * 0.32);
    input.style.height = `${Math.max(96, Math.min(input.scrollHeight, cap))}px`;
    input.style.overflowY = input.scrollHeight > cap ? 'auto' : 'hidden';
  }, [text]);

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    const value = text.trim();
    if (!value || submitting) return;
    setSubmitting(true);
    try {
      await onSubmitText(value);
      setText('');
    } catch {
      inputRef.current?.focus();
    } finally {
      setSubmitting(false);
    }
  };

  const canSend = !!text.trim() && !submitting;

  return (
    <form
      onSubmit={(event) => void submit(event)}
      className={
        'relative flex w-[min(900px,100%)] min-w-0 flex-col overflow-hidden rounded-2xl border ' +
        'border-white/[0.08] bg-card/90 shadow-[inset_0_1px_0_rgba(255,255,255,0.03),0_18px_46px_-28px_rgba(0,0,0,0.9)] ' +
        'backdrop-blur-xl transition-[border-color,box-shadow] duration-(--duration-fast) ' +
        'focus-within:border-white/[0.14] focus-within:shadow-floating'
      }
    >
      <textarea
        ref={inputRef}
        rows={1}
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            event.currentTarget.form?.requestSubmit();
          }
        }}
        placeholder="Ask to make changes, @mention files, run /commands"
        aria-label="Ask Vox"
        className={
          'block min-h-[96px] w-full resize-none bg-transparent px-4 pt-4 pb-2 text-[14.5px] ' +
          'leading-6 text-foreground outline-none placeholder:text-muted-foreground/70'
        }
      />

      {/* Toolbar: reasoning effort on the left, actions on the right. */}
      <div className="flex items-center gap-1 px-2.5 pb-2 pt-1">
        <button type="button" className={`${toolBtn} text-[12.5px] font-medium`} aria-label="Reasoning effort" title="Effort">
          <Icon icon={ReasoningGlyph} size="xsm" color="inherit" />
          High
        </button>

        <div className="ml-auto flex items-center gap-1">
          <button
            type="button"
            onClick={onEnterVoice}
            className={`${toolBtn} h-8 w-8 justify-center`}
            aria-label="Switch to voice"
            title="Voice mode"
          >
            <Icon icon={VoiceModeGlyph} size="sm" color="inherit" />
          </button>
          <button
            type="submit"
            disabled={!canSend}
            aria-label="Send"
            className={
              'flex h-8 w-8 items-center justify-center rounded-lg outline-none ' +
              'transition-[background,color,box-shadow,transform,opacity] duration-(--duration-fast) ' +
              'active:scale-95 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-agent ' +
              (canSend
                ? 'bg-agent text-primary-foreground shadow-[0_5px_16px_-7px_var(--agent)] hover:brightness-110'
                : 'bg-white/[0.06] text-muted-foreground/55')
            }
          >
            <Icon icon={RunGlyph} size="sm" color="inherit" />
          </button>
        </div>
      </div>
    </form>
  );
}
