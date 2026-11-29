/** Decorative Baymax face. Eye gestures use CSS so the idle tab owns no animation timers. */
export function VoiceLauncherFace({ className = '' }: { className?: string }): React.JSX.Element {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      viewBox="0 0 34 25"
      width="24"
      height="18"
      className={`voice-launcher-face pointer-events-none block shrink-0 ${className}`}
    >
      <rect className="voice-launcher-head" width="34" height="25" rx="12.5" />
      <g className="voice-launcher-gaze">
        <line x1="13" y1="12.5" x2="21" y2="12.5" strokeWidth="1.6" strokeLinecap="round" />
        <g className="voice-launcher-open-eyes">
          <circle className="voice-launcher-eye-left" cx="10" cy="12.5" r="3" stroke="none" />
          <circle className="voice-launcher-eye-right" cx="24" cy="12.5" r="3" stroke="none" />
        </g>
        <g className="voice-launcher-smile" fill="none" strokeWidth="1.6" strokeLinecap="round">
          <path d="M7 12.5 Q10 6.5 13 12.5 M21 12.5 Q24 6.5 27 12.5" />
        </g>
      </g>
    </svg>
  );
}
