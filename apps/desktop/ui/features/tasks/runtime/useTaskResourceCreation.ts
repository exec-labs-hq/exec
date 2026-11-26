import { useLayoutEffect, useRef, useState } from 'react';
import type { ResourceCreateActions } from '../../../components/menu/ResourceCreateRows.js';
import { newArtifactTab } from '../../../entities/workspace-tab/model/artifact-tabs.js';
import { newCanvasTab } from '../../../entities/workspace-tab/model/canvas-tabs.js';
import { artifactProjectCreate } from '../../../platform/tauri/artifacts.js';
import { createTaskBrowser } from '../../../platform/tauri/browser-task.js';
import { createPersonalMarkdown } from '../../../platform/tauri/personal-resources.js';
import { studioProjectCreate } from '../../../platform/tauri/studio/projects.js';
import { releaseTaskBrowserAdmissions } from '../../workspace/browser/public.js';
import { mapOpenedResource } from '../model/personal-open-map.js';
import type { TaskResourcePanelController } from './useTaskResourcePanel.js';

type Resource = 'markdown' | 'browser' | 'canvas' | 'editor' | 'artifact';
type AdoptArgs = Parameters<TaskResourcePanelController['adoptTab']>;
const FAILURE: Record<Resource, string> = {
  markdown: 'Could not create a Markdown document. Try again.',
  browser: 'Could not open a browser tab. Try again.',
  canvas: 'Could not create a Canvas. Try again.',
  editor: 'Could not create a video. Try again.',
  artifact: 'Could not create an artifact. Try again.',
};

async function createResource(threadId: string, kind: Resource): Promise<AdoptArgs> {
  switch (kind) {
    case 'markdown': {
      const opened = await createPersonalMarkdown(threadId);
      const resolved = mapOpenedResource(opened);
      if (opened.threadId !== threadId || opened.kind !== 'document' || opened.access !== 'edit' ||
        resolved.status !== 'ready' || resolved.tab.kind !== 'edit' || resolved.tab.readOnly ||
        resolved.tab.content === null || !resolved.tab.personalSha256) throw new Error(FAILURE.markdown);
      return [resolved.tab, 'document', opened.resourceId];
    }
    case 'browser': {
      const { tab, resourceId } = await createTaskBrowser(threadId);
      return [tab, 'browser', resourceId, { sessionOnly: true }];
    }
    case 'canvas':
    case 'editor': {
      const editor = kind === 'editor';
      const title = editor ? 'Untitled video' : 'Untitled canvas';
      const created = await studioProjectCreate({
        thread_id: threadId, title, draft: true,
        ...(editor && { editor }),
      });
      if (!created.draft) throw new Error(FAILURE[kind]);
      return [newCanvasTab({ ...created, title, threadId, ...(editor && { surface: 'editor' }) }), 'canvas', created.projectId];
    }
    case 'artifact': {
      const created = await artifactProjectCreate({ thread_id: threadId, title: 'Untitled artifact', draft: true });
      if (!created.draft) throw new Error(FAILURE.artifact);
      return [newArtifactTab({ ...created, threadId, draft: true }), 'artifact', created.artifactId];
    }
  }
}

/** One creation in flight per Bot scope. A completion from a retired scope never opens a tab. */
export function useTaskResourceCreation(threadId: string | undefined, controller: Pick<TaskResourcePanelController, 'adoptTab' | 'state'>, onMutation: () => void) {
  const latest = useRef({ threadId, controller, onMutation });
  const owner = useRef<object | null>(null);
  const pending = useRef<object | null>(null);
  const browserAwaitingCommit = useRef<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useLayoutEffect(() => {
    latest.current = { threadId, controller, onMutation };
    const label = browserAwaitingCommit.current;
    if (label && controller.state.entries.some(({ tab }) => tab?.kind === 'browser' && tab.webviewLabel === label)) {
      // The committed entry is now owned by useTaskBrowserPages.
      browserAwaitingCommit.current = null;
    }
  }, [threadId, controller, onMutation]);
  useLayoutEffect(() => () => {
    const label = browserAwaitingCommit.current;
    browserAwaitingCommit.current = null;
    if (label) releaseTaskBrowserAdmissions([label]);
  }, []);
  useLayoutEffect(() => {
    owner.current = {};
    pending.current = null;
    setError(null);
    return () => { owner.current = null; };
  }, [threadId]);

  const create = async (kind: Resource): Promise<void> => {
    const scope = owner.current;
    if (!threadId || !scope || pending.current || browserAwaitingCommit.current) return;
    const operation = {};
    pending.current = operation;
    setError(null);
    const current = () => owner.current === scope && latest.current.threadId === threadId;
    try {
      const entry = await createResource(threadId, kind);
      if (!current()) {
        if (entry[0].kind === 'browser') releaseTaskBrowserAdmissions([entry[0].webviewLabel]);
        return;
      }
      const accepted = latest.current.controller.adoptTab(...entry);
      if (entry[0].kind === 'browser') {
        if (accepted) browserAwaitingCommit.current = entry[0].webviewLabel;
        else releaseTaskBrowserAdmissions([entry[0].webviewLabel]);
      }
      if (kind !== 'browser') latest.current.onMutation();
    } catch {
      if (current()) setError(FAILURE[kind]);
    } finally {
      if (pending.current === operation) pending.current = null;
    }
  };
  const actions: ResourceCreateActions | undefined = threadId ? {
    onNewMarkdown: () => { void create('markdown'); },
    onNewBrowser: () => { void create('browser'); },
    onNewCanvas: () => { void create('canvas'); },
    onNewEditor: () => { void create('editor'); },
    onNewArtifact: () => { void create('artifact'); },
  } : undefined;
  return { actions, error: threadId ? error : null };
}
