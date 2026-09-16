/**
 * Composer - the workspace's text-first request box.
 * A large auto-growing textarea over a toolbar: model picker + inert scope
 * affordances on the left, attach/voice/send on the right. It is the default
 * input for the live workspace; the voice toggle hands off to VoiceCluster.
 * How it fits: ExecConsoleApp renders this in the docked anchor and passes onSubmitText
 * (-> sendText) and onEnterVoice (-> wake); this owns only the draft text.
 */
import { useState, type FormEvent } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import { CheckGlyph, ChevronDownGlyph, ReasoningGlyph, RunGlyph, TextModeGlyph, VoiceModeGlyph } from '../../../components/icons/index.js';

export interface ComposerTargetOption {
  id: string;
  title: string;
}

export interface ComposerProps {
  onSubmitText: (text: string) => void | Promise<void>;
  /** Switch to the voice panel (VoiceCluster). */
  onEnterVoice: () => void;
  targetOptions?: ComposerTargetOption[];
  selectedTargetId?: string | null;
  onTargetChange?: (targetId: string) => void;
}

/**
 * Fixed height of the composer input once it is expanded (focused or holding a
 * draft). It never grows beyond this: extra content scrolls inside. Collapsed
 * it hugs a single line. Capped with `vh` so it stays sane on short windows.
 */
const EXPANDED_INPUT_HEIGHT = 'min(110px, 12vh)';

/** Ghost toolbar button used for the secondary scope affordances. */
const toolBtn =
  'flex h-7 items-center gap-1.5 rounded-sm px-1.5 text-muted-foreground outline-none ' +
  'transition-[background,color] duration-(--duration-fast) hover:bg-muted hover:text-foreground ' +
  'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-agent';

export function Composer({
  onSubmitText,
  onEnterVoice,
  targetOptions = [],
  selectedTargetId = null,
  onTargetChange,
}: ComposerProps): React.JSX.Element {
  const [text, setText] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [targetPickerOpen, setTargetPickerOpen] = useState(false);

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    const value = text.trim();
    if (!value || submitting) return;
    setSubmitting(true);
    try {
      await onSubmitText(value);
      setText('');
    } catch {
      // keep the draft on failure
    } finally {
      setSubmitting(false);
    }
  };

  const canSend = !!text.trim() && !submitting;
  const selectedTarget = targetOptions.find((option) => option.id === selectedTargetId) ?? targetOptions[0] ?? null;
  const showTargetSelector = targetOptions.length > 0 && !!onTargetChange;
  const canPickTarget = targetOptions.length > 1;

  return (
    <form
      onSubmit={(event) => void submit(event)}
      className={
        'relative flex w-full min-w-0 flex-col overflow-visible rounded-t-dock border border-b-0 ' +
        'border-border bg-card/90 shadow-panel ' +
        'backdrop-blur-xl transition-[border-color,box-shadow] duration-(--duration-medium) ease-emphasized ' +
        'focus-within:border-border-strong focus-within:shadow-floating'
      }
    >
      {showTargetSelector && (
        <div className="flex h-7 shrink-0 items-center gap-1.5 border-b border-border/70 px-2.5 text-[11.5px]">
          <span className="text-muted-foreground">Sending to</span>
          <div className="relative min-w-0">
            <button
              type="button"
              aria-haspopup={canPickTarget ? 'listbox' : undefined}
              aria-expanded={canPickTarget ? targetPickerOpen : undefined}
              disabled={!canPickTarget}
              onClick={() => { if (canPickTarget) setTargetPickerOpen((open) => !open); }}
              className={
                'flex h-5 min-w-0 items-center gap-1 rounded-sm px-1.5 text-left text-[12px] font-medium text-foreground outline-none transition-colors duration-(--duration-fast) ' +
                (canPickTarget ? 'hover:bg-muted focus-visible:bg-muted' : 'cursor-default')
              }
            >
              <span className="max-w-[150px] truncate">{selectedTarget?.title ?? 'Untitled'}</span>
              {canPickTarget && <Icon icon={ChevronDownGlyph} size="xsm" color="secondary" />}
            </button>

            {targetPickerOpen && canPickTarget && (
              <div
                role="listbox"
                aria-label="Choose chat session"
                onWheel={(event) => event.stopPropagation()}
                className="absolute bottom-[calc(100%+5px)] left-0 z-50 max-h-[148px] w-[220px] overflow-y-auto rounded-card border border-border-strong bg-card/98 p-1 shadow-floating backdrop-blur-xl [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
              >
                {targetOptions.map((option) => {
                  const selected = option.id === selectedTarget?.id;
                  return (
                    <button
                      key={option.id}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      onClick={() => {
                        onTargetChange(option.id);
                        setTargetPickerOpen(false);
                      }}
                      className="flex h-7 w-full items-center gap-1.5 rounded-sm px-1.5 text-left text-[12px] text-foreground transition-colors duration-(--duration-fast) hover:bg-muted focus-visible:bg-muted focus-visible:outline-none"
                    >
                      <Icon icon={TextModeGlyph} size="xsm" color="secondary" />
                      <span className="min-w-0 flex-1 truncate">{option.title}</span>
                      {selected && <Icon icon={CheckGlyph} size="xsm" color="inherit" />}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      <textarea
        rows={1}
        value={text}
        onChange={(event) => setText(event.target.value)}
        onFocus={() => setExpanded(true)}
        onBlur={() => { if (!text.trim()) setExpanded(false); }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            event.currentTarget.form?.requestSubmit();
          }
        }}
        placeholder="Ask to make changes, @mention files, run /commands"
        aria-label="Ask Exec"
        style={expanded ? { height: EXPANDED_INPUT_HEIGHT } : undefined}
        className={
          'block w-full resize-none overflow-y-auto bg-transparent px-4 pt-3.5 text-[14.5px] ' +
          'leading-6 text-foreground outline-none placeholder:text-muted-foreground/70 ' +
          'transition-[height,padding] duration-(--duration-medium) ease-emphasized ' +
          (expanded ? 'pb-2' : 'pb-3.5')
        }
      />

      {/* Toolbar collapses to zero height until the composer is focused. */}
      <div
        className={
          'grid overflow-hidden transition-[grid-template-rows,opacity] duration-(--duration-medium) ease-emphasized ' +
          (expanded ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0')
        }
      >
        <div className="min-h-0 overflow-hidden">
      <div className="flex items-center gap-1 px-2.5 pb-2 pt-1">
        <button type="button" className={`${toolBtn} text-[12.5px] font-medium`} aria-label="Reasoning effort" title="Effort">
          <Icon icon={ReasoningGlyph} size="xsm" color="inherit" />
          High
        </button>

        <div className="ml-auto flex items-center gap-1">
          <Tooltip content="Switch to voice" hasHoverIndication={false}>
            <button
              type="button"
              onClick={onEnterVoice}
              className={`${toolBtn} h-8 w-8 justify-center`}
              aria-label="Switch to voice"
            >
              <Icon icon={VoiceModeGlyph} size="sm" color="inherit" />
            </button>
          </Tooltip>
          <Tooltip content="Send" hasHoverIndication={false}>
            <button
              type="submit"
              disabled={!canSend}
              aria-label="Send"
            className={
              'flex h-8 w-8 items-center justify-center rounded-sm outline-none ' +
              'transition-[background,color,box-shadow,transform,opacity] duration-(--duration-fast) ' +
              'active:scale-95 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-agent ' +
              (canSend
                ? 'bg-agent text-primary-foreground shadow-control hover:brightness-110'
                : 'bg-muted text-muted-foreground/55')
            }
          >
            <Icon icon={RunGlyph} size="sm" color="inherit" />
            </button>
          </Tooltip>
        </div>
      </div>
        </div>
      </div>
    </form>
  );
}
