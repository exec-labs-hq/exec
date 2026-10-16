import { useMemo } from 'react';
import type { TurnArtifact, TurnArtifactsPort } from '../../../../features/conversations/public.js';
import type { ArtifactTabCommands } from '../../../../features/artifacts/public.js';
import { subscribeArtifactChanges } from '../../../../features/artifacts/public.js';
import { artifactProjectChangedSince } from '../../../../platform/tauri/artifacts.js';

type Commands = Pick<ArtifactTabCommands, 'openArtifactTab' | 'saveArtifactDraft'>;

/**
 * Connects the transcript's artifact cards to the artifacts feature, which conversations must not import.
 * Opening goes through the same tab command as the Open picker, so a card and the picker can never disagree.
 */
export function useTurnArtifactsPort(threadId: string | null, commands: Commands): TurnArtifactsPort | null {
  const { openArtifactTab, saveArtifactDraft } = commands;
  return useMemo(() => {
    if (!threadId) return null;
    const open = async (artifact: TurnArtifact): Promise<string> => {
      const tabId = await openArtifactTab(artifact.slug, artifact.artifactId, artifact.draft);
      if (!tabId) throw new Error('The artifact could not be opened.');
      return tabId;
    };
    return {
      subscribe: (listener) => subscribeArtifactChanges(threadId, listener),
      changedSince: async (since) => {
        const { artifacts } = await artifactProjectChangedSince({ thread_id: threadId, since });
        return artifacts.flatMap((row): TurnArtifact[] =>
          row.artifactId && !row.missing
            ? [{ artifactId: row.artifactId, slug: row.slug, title: row.title, draft: row.draft }]
            : [],
        );
      },
      open: async (artifact) => { await open(artifact); },
      save: async (artifact) => saveArtifactDraft(await open(artifact)),
    };
  }, [threadId, openArtifactTab, saveArtifactDraft]);
}
