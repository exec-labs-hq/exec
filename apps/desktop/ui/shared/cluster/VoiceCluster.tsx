/**
 * VoiceCluster — one shared, text-free voice control for hub and overlay.
 * Detached circular controls surround Aura; typed fallback and context menus
 * expand above the cluster so spoken/transcribed text never enters the aura.
 */
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { Popover } from '@astryxdesign/core/Popover';
import type { SessionState } from '../events.js';
import {
  CheckGlyph,
  CollapseComposerGlyph,
  ExpandComposerGlyph,
  FastGlyph,
  KeyboardGlyph,
  LockGlyph,
  MicGlyph,
  ModelGlyph,
  MuteGlyph,
  RunGlyph,
} from '../icons.js';
import { Aura } from './Aura.js';
import { usePttLock } from './usePttLock.js';
import {
  resizeFor,
  setModelProfile,
  type ModelProfile,
} from '../ipc.js';

export interface VoiceClusterProps {
  state: SessionState;
  muted?: boolean;
  ambient?: boolean;
  surface?: 'hub' | 'overlay';
  /** True only for the surface that currently owns voice controls (docked hub
   * or undocked overlay), preventing a duplicate 15s lock invoke. */
  enablePttLock?: boolean;
  extraControls?: ReactNode;
  onActivate?: () => void;
  onMuteChange?: (muted: boolean) => void;
  onSubmitText?: (text: string) => void | Promise<void>;
  onTypingChange?: (typing: boolean) => void;
  /** Immediately clear parent-owned captions/status while native Escape ends the session. */
  onEscape?: () => void;
}

const STATE_LABEL: Record<SessionState, string> = {
  idle: 'Voice ready',
  listening: 'Listening',
  ptt_capture: 'Push-to-talk recording',
  handsfree_locked: 'Hands-free listening',
  thinking: 'Thinking',
  speaking: 'Speaking',
  acting: 'Running tools',
  background: 'Working in background',
  error: 'Voice error',
};

const MODEL_PROFILES: ReadonlyArray<{
  value: ModelProfile;
  label: string;
  summary: string;
  description: string;
  bestFor: string;
}> = [
  {
    value: 'fast',
    label: 'Vox Fast',
    summary: 'Lowest latency',
    description: 'A lightweight model tuned for quick questions and focused edits.',
    bestFor: 'Small changes, navigation, and rapid back-and-forth',
  },
  {
    value: 'balanced',
    label: 'Vox Pro',
    summary: 'Recommended',
    description: 'The best balance of coding ability, reasoning, and response speed.',
    bestFor: 'Everyday development, debugging, and feature work',
  },
  {
    value: 'powerful',
    label: 'Vox Max',
    summary: 'Most capable',
    description: 'The strongest configured model for complex reasoning and larger changes.',
    bestFor: 'Architecture, difficult bugs, and multi-file implementation',
  },
];

function savedModelProfile(): ModelProfile {
  const saved = window.localStorage.getItem('vox:model-profile');
  return saved === 'fast' || saved === 'powerful' ? saved : 'balanced';
}

const controlClass =
  'flex h-12 w-12 shrink-0 items-center justify-center rounded-full border border-white/[0.045] ' +
  'bg-control text-control-foreground shadow-control backdrop-blur-xl transition-[color,background,transform,opacity] ' +
  'duration-(--duration-fast) hover:bg-accent hover:text-foreground active:scale-95 ' +
  'outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-agent';

/** Own the high-frequency PTT timer so its progress does not re-render peers. */
function LockControl({
  state,
  enabled,
}: {
  state: SessionState;
  enabled: boolean;
}): React.JSX.Element {
  const pttLock = usePttLock(state, enabled);
  const complete = state === 'handsfree_locked';
  const progress = complete ? 1 : pttLock.progress;
  // A zero-length round-capped stroke paints as a stray dot. Wait until a
  // real arc exists so the lock affordance enters as an intentional sweep.
  const showProgress = complete || progress >= 0.02;

  return (
    <div
      className="relative flex h-12 w-12 shrink-0 items-center justify-center"
      aria-label={complete ? 'Hands-free locked' : 'Hold push-to-talk to lock hands-free'}
    >
      <svg
        aria-hidden="true"
        viewBox="0 0 48 48"
        className={
          'pointer-events-none absolute inset-0 z-10 -rotate-90 transition-opacity duration-(--duration-medium) ' +
          (showProgress ? 'opacity-100' : 'opacity-0')
        }
      >
        <circle cx="24" cy="24" r="21" fill="none" stroke="var(--border)" strokeWidth="1.5" />
        <circle
          cx="24"
          cy="24"
          r="21"
          fill="none"
          stroke="var(--muted-foreground)"
          strokeWidth="2"
          strokeLinecap="round"
          pathLength="1"
          strokeDasharray="1"
          strokeDashoffset={1 - progress}
          className="transition-[stroke-dashoffset] duration-100"
        />
      </svg>
      <span
        className={
          'flex h-12 w-12 items-center justify-center rounded-full border shadow-control backdrop-blur-xl ' +
          'transition-[background,color,border-color] duration-(--duration-medium) ' +
          (complete
            ? 'border-border-strong bg-accent text-foreground'
            : 'border-white/[0.045] bg-control text-control-foreground')
        }
      >
        <Icon icon={LockGlyph} size="md" color="inherit" />
      </span>
    </div>
  );
}

export function VoiceCluster({
  state,
  muted = false,
  ambient = false,
  surface = 'hub',
  enablePttLock = true,
  extraControls,
  onActivate,
  onMuteChange,
  onSubmitText,
  onTypingChange,
  onEscape,
}: VoiceClusterProps): React.JSX.Element {
  const [typing, setTyping] = useState(false);
  const [text, setText] = useState('');
  const [composerExpanded, setComposerExpanded] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [modelProfile, setModelProfileState] = useState<ModelProfile>(savedModelProfile);
  const [modelPreview, setModelPreview] = useState<ModelProfile>(savedModelProfile);
  const [modelOpen, setModelOpen] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const live = state !== 'idle' && state !== 'background';
  const ambientControl = ambient
    ? 'pointer-events-none opacity-0 group-hover/cluster:pointer-events-auto group-hover/cluster:opacity-100 group-focus-within/cluster:pointer-events-auto group-focus-within/cluster:opacity-100'
    : 'opacity-100';
  const previewProfile =
    MODEL_PROFILES.find((profile) => profile.value === modelPreview) ?? MODEL_PROFILES[1]!;

  useEffect(() => {
    if (typing) {
      inputRef.current?.focus();
    } else {
      // Every new keyboard-entry session starts compact rather than retaining
      // an expansion that was useful for a previous draft.
      setComposerExpanded(false);
    }
    onTypingChange?.(typing);
  }, [onTypingChange, typing]);

  // Escape is the single "back to voice-ready" gesture. Native owns ending
  // PTT/hands-free so it still works when no Vox webview has focus; this local
  // capture synchronously collapses transient UI that native state cannot see.
  useEffect(() => {
    const handleEscape = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      onEscape?.();
      if (!typing && !modelOpen) return;
      event.preventDefault();
      event.stopPropagation();
      setModelOpen(false);
      setTyping(false);
      setText('');
    };
    document.addEventListener('keydown', handleEscape, true);
    return () => document.removeEventListener('keydown', handleEscape, true);
  }, [modelOpen, onEscape, typing]);

  // Keep context entry compact until content needs room. Manual expansion adds
  // a useful drafting area, but remains bounded so the workspace stays visible.
  useEffect(() => {
    const input = inputRef.current;
    if (!input || !typing) return;
    // Reset to zero before reading scrollHeight. `auto` can inherit a previous
    // flex-influenced size and make an empty composer appear needlessly tall.
    input.style.height = '0px';
    const contentHeight = input.scrollHeight;
    const minimum = composerExpanded ? 120 : 76;
    const cap = Math.min(
      composerExpanded ? 180 : 140,
      window.innerHeight * (composerExpanded ? 0.28 : 0.22),
    );
    const boundedMinimum = Math.min(minimum, cap);
    input.style.height = `${Math.max(boundedMinimum, Math.min(contentHeight, cap))}px`;
    input.style.overflowY = contentHeight > cap ? 'auto' : 'hidden';
  }, [composerExpanded, text, typing]);

  const setModelOpenState = (open: boolean): void => {
    if (open) setModelPreview(modelProfile);
    setModelOpen(open);
    if (surface === 'overlay') void resizeFor(open ? 'model_picker' : state);
  };

  const selectModelProfile = async (profile: ModelProfile): Promise<void> => {
    const previous = modelProfile;
    setModelProfileState(profile);
    window.localStorage.setItem('vox:model-profile', profile);
    setModelOpenState(false);
    try {
      await setModelProfile(profile);
    } catch {
      setModelProfileState(previous);
      window.localStorage.setItem('vox:model-profile', previous);
    }
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const value = text.trim();
    if (!value || submitting) return;
    setSubmitting(true);
    try {
      await onSubmitText?.(value);
      setText('');
      setTyping(false);
    } catch {
      // Keep the draft intact; the window-level core error surface explains
      // the failure while the textarea remains ready for correction/retry.
      inputRef.current?.focus();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="relative flex w-full min-w-0 flex-col items-center gap-2" aria-label={STATE_LABEL[state]} aria-live="polite">
      {typing && (
        <form
          onSubmit={(event) => void submit(event)}
          className={
            'relative w-[min(640px,100%)] min-w-0 overflow-hidden rounded-2xl border ' +
            'border-white/[0.07] bg-card/90 shadow-[inset_0_1px_0_rgba(255,255,255,0.03),0_16px_42px_-26px_rgba(0,0,0,0.9)] ' +
            'backdrop-blur-xl transition-[border-color,box-shadow] duration-(--duration-fast) ' +
            'focus-within:border-white/[0.12] focus-within:shadow-floating'
          }
        >
          <textarea
            ref={inputRef}
            rows={1}
            value={text}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                setTyping(false);
                return;
              }
              if (
                event.key === 'Enter' &&
                !event.shiftKey &&
                !event.nativeEvent.isComposing
              ) {
                event.preventDefault();
                event.currentTarget.form?.requestSubmit();
              }
            }}
            placeholder={live ? 'Add context while Vox listens…' : 'Type a request…'}
            aria-label="Type additional context"
            className={
              'block min-h-[76px] w-full resize-none bg-transparent py-4 pl-4 pr-14 text-[14px] ' +
              'leading-5 text-foreground outline-none placeholder:text-muted-foreground/75'
            }
          />
          <div className="absolute inset-y-1.5 right-2 flex w-9 flex-col items-center justify-center gap-1">
            <button
              type="button"
              onClick={() => setComposerExpanded((expanded) => !expanded)}
              aria-label={composerExpanded ? 'Collapse composer' : 'Expand composer'}
              aria-pressed={composerExpanded}
              title={composerExpanded ? 'Collapse composer' : 'Expand composer'}
              className={
                'flex h-6 w-9 items-center justify-center rounded-lg text-muted-foreground/70 outline-none ' +
                'transition-[background,color,transform] duration-(--duration-fast) hover:bg-white/[0.055] ' +
                'hover:text-foreground active:scale-90 focus-visible:outline focus-visible:outline-2 ' +
                'focus-visible:outline-offset-1 focus-visible:outline-agent'
              }
            >
              <Icon
                icon={composerExpanded ? CollapseComposerGlyph : ExpandComposerGlyph}
                size="xsm"
                color="inherit"
              />
            </button>
            <button
              type="submit"
              disabled={!text.trim() || submitting}
              aria-label="Send context"
              className={
                'flex h-9 w-9 items-center justify-center rounded-xl outline-none ' +
                'transition-[background,color,box-shadow,transform,opacity] duration-(--duration-fast) ' +
                'active:scale-95 focus-visible:outline focus-visible:outline-2 ' +
                'focus-visible:outline-offset-1 focus-visible:outline-agent ' +
                (text.trim() && !submitting
                  ? 'bg-agent text-primary-foreground shadow-[0_5px_16px_-7px_var(--agent)] hover:brightness-110'
                  : 'bg-white/[0.045] text-muted-foreground/55')
              }
            >
              <Icon icon={RunGlyph} size="sm" color="inherit" />
            </button>
          </div>
        </form>
      )}

      <div className="group/cluster flex items-center justify-center gap-3">
        <button
          type="button"
          className={`${controlClass} ${ambientControl} ${muted ? 'border-danger/50 bg-danger/20 text-danger' : ''}`}
          aria-label={muted ? 'Unmute microphone' : 'Mute microphone'}
          aria-pressed={muted}
          onClick={() => onMuteChange?.(!muted)}
        >
          <Icon icon={muted ? MuteGlyph : MicGlyph} size="sm" color="secondary" />
        </button>

        <LockControl state={state} enabled={enablePttLock} />

        <div className="relative flex h-12 items-center justify-center">
          <button
            type="button"
            className="h-12 rounded-full outline-none transition-opacity duration-(--duration-fast) active:opacity-85 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-agent"
            aria-label={STATE_LABEL[state]}
            onClick={onActivate}
          >
            <Aura state={state} muted={muted} />
          </button>
        </div>

        <button
          type="button"
          className={`${controlClass} ${ambientControl} ${typing ? 'bg-accent text-foreground ring-1 ring-inset ring-agent/35' : ''}`}
          aria-label="Type instead"
          aria-pressed={typing}
          onClick={() => setTyping((open) => !open)}
        >
          <Icon icon={KeyboardGlyph} size="sm" color="secondary" />
        </button>
        <Popover
          isOpen={modelOpen}
          onOpenChange={setModelOpenState}
          placement="above"
          alignment="center"
          width={372}
          label="Choose model profile"
          hasCloseButton={false}
          content={
            <div className="grid grid-cols-[140px_minmax(0,1fr)] gap-1 p-0.5">
              <div className="flex flex-col gap-0.5 rounded-lg border border-border bg-muted/20 p-1">
                <div className="px-1.5 pb-1 pt-1 text-[10.5px] font-medium text-muted-foreground">
                  Models
                </div>
                {MODEL_PROFILES.map((profile) => {
                  const selected = profile.value === modelProfile;
                  const previewed = profile.value === modelPreview;
                  return (
                    <button
                      key={profile.value}
                      type="button"
                      onPointerEnter={() => setModelPreview(profile.value)}
                      onFocus={() => setModelPreview(profile.value)}
                      onClick={() => void selectModelProfile(profile.value)}
                      className={
                        'flex h-9 w-full items-center gap-1.5 rounded-md px-1.5 text-left outline-none ' +
                        'transition-[background,color,box-shadow] duration-(--duration-fast) ' +
                        'hover:bg-muted/70 focus-visible:bg-muted ' +
                        (selected
                          ? 'bg-accent text-foreground shadow-inset-hairline'
                          : previewed
                            ? 'bg-muted/60 text-foreground'
                            : 'text-muted-foreground')
                      }
                    >
                      <Icon
                        icon={profile.value === 'fast' ? FastGlyph : ModelGlyph}
                        size="sm"
                        color={selected ? 'primary' : 'secondary'}
                      />
                      <span className="min-w-0 flex-1 truncate text-[12px] font-medium">
                        {profile.label}
                      </span>
                      {selected && <Icon icon={CheckGlyph} size="xsm" color="inherit" />}
                    </button>
                  );
                })}
              </div>

              <div className="flex min-w-0 flex-col rounded-lg border border-border bg-muted/30 p-2.5">
                <div className="flex items-center gap-2">
                  <Icon
                    icon={previewProfile.value === 'fast' ? FastGlyph : ModelGlyph}
                    size="sm"
                    color="secondary"
                  />
                  <span className="text-[12.5px] font-semibold text-foreground">
                    {previewProfile.label}
                  </span>
                </div>
                <p className="mb-0 mt-1.5 text-[11.5px] leading-[1.4] text-foreground">
                  {previewProfile.description}
                </p>
                <p className="mb-0 mt-1.5 text-[10.5px] leading-[1.35] text-muted-foreground">
                  {previewProfile.bestFor}
                </p>
                <div className="mt-2 border-t border-border pt-1.5 text-[10px] leading-4 text-muted-foreground">
                  {previewProfile.summary} · Uses your configured provider
                </div>
              </div>
            </div>
          }
        >
          {(triggerProps) => (
            <button
              {...triggerProps}
              type="button"
              className={`${controlClass} ${modelOpen ? 'bg-accent text-foreground' : ''}`}
              aria-label="Choose model"
              aria-pressed={modelOpen}
              title="Model"
            >
              <Icon icon={ModelGlyph} size="sm" color="secondary" />
            </button>
          )}
        </Popover>
        <span className={`contents transition-opacity duration-(--duration-fast) ${ambientControl}`}>{extraControls}</span>
      </div>
    </div>
  );
}
