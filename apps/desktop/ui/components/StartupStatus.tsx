import { useEffect, useState } from 'react';
import { LoadingIndicator } from './LoadingIndicator.js';

const MESSAGES = ['Preparing secure session', 'Loading'] as const;
const STEP_MS = 1800;

// Module-level so the sequence continues if the loading screen remounts.
const startedAt = Date.now();

function currentIndex(): number {
  return Math.min(Math.floor((Date.now() - startedAt) / STEP_MS), MESSAGES.length - 1);
}

/** One startup status line that moves through the loading messages in place. */
export function StartupStatus(): React.JSX.Element {
  const [index, setIndex] = useState(currentIndex);
  useEffect(() => {
    if (index >= MESSAGES.length - 1) return;
    const id = window.setTimeout(() => setIndex(currentIndex()), STEP_MS);
    return () => window.clearTimeout(id);
  }, [index]);
  return (
    <LoadingIndicator label={MESSAGES[index] ?? MESSAGES[0]} className="justify-center text-center type-caption text-muted-foreground" />
  );
}
