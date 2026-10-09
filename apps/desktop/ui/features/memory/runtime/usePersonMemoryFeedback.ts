import { useState } from 'react';
import { submitMemoryFeedback } from '../api/client.js';
import type { PersonFeedbackChoice } from '../components/MemoryFeedback.js';
import type { FeedbackRating } from '../model/types.js';

export function usePersonMemoryFeedback(memoryId: string, onError: (message: string | null) => void) {
  const [value, setValue] = useState<FeedbackRating | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (rating: PersonFeedbackChoice) => {
    try {
      setBusy(true); onError(null);
      await submitMemoryFeedback({ memory_id: memoryId, rating });
      setValue(rating);
    } catch (cause) {
      onError(cause instanceof Error ? cause.message : 'Unable to record feedback');
    } finally { setBusy(false); }
  };
  return { value, setValue, busy, submit };
}
