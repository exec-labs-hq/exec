/**
 * Shared model-profile data for the voice cluster (and any future model UI).
 * One source of truth for the profile list and the locally persisted choice so
 * surfaces cannot drift apart.
 */
import type { ModelProfile } from '../ipc.js';

export const MODEL_PROFILES: ReadonlyArray<{
  value: ModelProfile;
  label: string;
  summary: string;
  description: string;
  bestFor: string;
}> = [
  {
    value: 'fast',
    label: 'Exec Fast',
    summary: 'Lowest latency',
    description: 'A lightweight model tuned for quick questions and focused edits.',
    bestFor: 'Small changes, navigation, and rapid back-and-forth',
  },
  {
    value: 'balanced',
    label: 'Exec Pro',
    summary: 'Recommended',
    description: 'The best balance of coding ability, reasoning, and response speed.',
    bestFor: 'Everyday development, debugging, and feature work',
  },
  {
    value: 'powerful',
    label: 'Exec Max',
    summary: 'Most capable',
    description: 'The strongest configured model for complex reasoning and larger changes.',
    bestFor: 'Architecture, difficult bugs, and multi-file implementation',
  },
];

export function savedModelProfile(): ModelProfile {
  const saved = window.localStorage.getItem('exec:model-profile');
  return saved === 'fast' || saved === 'powerful' ? saved : 'balanced';
}
