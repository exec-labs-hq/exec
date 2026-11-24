import { useRef } from 'react';

import { startWindowDragging } from '../../../platform/tauri/window.js';

/** The pill's body is a native button; its controls are separate siblings above it. */
export function VoicePillOpenButton({ onOpen, onDrag = startWindowDragging, label = 'Open Exec', title = label, disabled = false, dragging = false, outlineClassName = 'focus-visible:outline-foreground', radiusClassName = 'rounded-pill' }: {
  onOpen: () => void;
  onDrag?: () => Promise<void>;
  label?: string;
  title?: string;
  disabled?: boolean;
  dragging?: boolean;
  outlineClassName?: string;
  radiusClassName?: string;
}): React.JSX.Element {
  const origin = useRef<{ id: number; x: number; y: number } | null>(null);
  const dragged = useRef(false);
  return (
    <button
      type="button"
      aria-label={label}
      title={title}
      disabled={disabled}
      className={`absolute inset-0 outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 ${radiusClassName} ${outlineClassName} ${dragging ? 'cursor-grabbing' : 'cursor-grab'}`}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        dragged.current = false;
        origin.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        const start = origin.current;
        if (start === null || start.id !== event.pointerId || (event.buttons & 1) === 0) return;
        // Small involuntary movement is still a click. Hand a deliberate drag to the OS once.
        if (Math.hypot(event.clientX - start.x, event.clientY - start.y) < 5) return;
        origin.current = null;
        dragged.current = true;
        void onDrag().catch(() => undefined);
      }}
      onPointerUp={() => { origin.current = null; }}
      onPointerCancel={() => { origin.current = null; }}
      onLostPointerCapture={() => { origin.current = null; }}
      onClick={(event) => {
        // Native dragging may consume mouseup, or deliver a trailing click. Neither opens Exec.
        // Keyboard and assistive activation have no pointer click count and remain available.
        if (!dragging && (!dragged.current || event.detail === 0)) onOpen();
      }}
    />
  );
}
