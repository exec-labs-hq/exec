/** One static audio symbol for sound presets; robot avatars belong to actual bot destinations. */
export function VoiceSoundMark(): React.JSX.Element {
  return (
    <span aria-hidden="true" className="flex size-6 shrink-0 items-center justify-center rounded-sm bg-muted text-muted-foreground">
      <svg width="16" height="16" viewBox="0 0 16 16" fill="none" focusable="false">
        <path d="M2 7v2m3-5v8m3-10v12m3-10v8m3-5v2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      </svg>
    </span>
  );
}
