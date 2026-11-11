import { useRef } from 'react';

import { startWindowDragging } from '../../../platform/tauri/window.js';

/** The pill's body is a native button; its controls are separate siblings above it. */
export function VoicePillOpenButton({ onOpen }: { onOpen: () => void }): React.JSX.Element {
  const origin = useRef<{ id: number; x: number; y: number } | null>(null);
  const dragged = useRef(false);
  return (
    <button
      type="button"
      aria-label="Open Exec"
      title="Open Exec"
      className="absolute inset-0 cursor-pointer rounded-pill outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-agent"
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
        void startWindowDragging();
      }}
      onPointerUp={() => { origin.current = null; }}
      onPointerCancel={() => { origin.current = null; }}
      onLostPointerCapture={() => { origin.current = null; }}
      onClick={(event) => {
        // Native dragging may consume mouseup, or deliver a trailing click. Neither opens Exec.
        // Keyboard and assistive activation have no pointer click count and remain available.
        if (!dragged.current || event.detail === 0) onOpen();
      }}
    />
  );
}
