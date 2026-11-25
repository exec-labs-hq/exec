import { useCallback, useEffect, useState } from 'react';
import { artifactProjectList } from '../../../platform/tauri/artifacts.js';
import { studioProjectList } from '../../../platform/tauri/studio/projects.js';
import { subscribeArtifactChanges } from '../../artifacts/public.js';
import { useSavedCanvasRefresh } from '../../studio/public.js';
import { workspaceTreePathKey, type WorkspaceFileTreeNode } from './model/file-tree.js';

const empty: ReadonlyMap<string, string> = new Map();

/** Resource titles are labels. File actions still use the real name and path from readDirectory. */
export function useWorkspaceResourceTitles(
  threadId: string | undefined, rootPath: string | null, tree: readonly WorkspaceFileTreeNode[], enabled: boolean,
): ReadonlyMap<string, string> {
  const root = rootPath && workspaceTreePathKey(rootPath);
  const wiring = tree.find(node => node.name === '.exec' && node.expanded)?.children ?? [];
  const expanded = (nodes: readonly WorkspaceFileTreeNode[], names: readonly string[]) =>
    nodes.some(node => node.kind === 'folder' && node.expanded && names.includes(node.name));
  const studio = enabled && (expanded(tree, ['canvases', 'editor']) || expanded(wiring, ['design', 'editor']));
  const artifacts = enabled && (expanded(tree, ['artifacts']) || expanded(wiring, ['artifacts']));
  const scope = JSON.stringify([root, threadId]);
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision(value => value + 1), []);
  const [snapshot, setSnapshot] = useState<{ scope: string; titles: ReadonlyMap<string, string> }>();
  useSavedCanvasRefresh(threadId, studio, refresh);
  useEffect(() => {
    if (threadId && artifacts) return subscribeArtifactChanges(threadId, refresh);
  }, [threadId, artifacts, refresh]);

  useEffect(() => {
    if (!root || !threadId || (!studio && !artifacts)) return;
    let current = true;
    const projects = studio ? studioProjectList({ thread_id: threadId }).then(result => result.projects) : [];
    const savedArtifacts = artifacts ? artifactProjectList({ thread_id: threadId }).then(result => result.artifacts) : [];
    void Promise.allSettled([projects, savedArtifacts]).then(([projects, savedArtifacts]) => {
      if (!current) return;
      const titles = new Map<string, string>();
      const label = (content: string, local: string, slug: string, title: string) => {
        titles.set(`${root}/${content}/${slug}`, title);
        titles.set(`${root}/.exec/${local}/${slug}`, title);
      };
      if (projects.status === 'fulfilled') {
        for (const project of projects.value) {
          if (project.missing) continue;
          if (project.surface === 'editor') label('editor', 'editor', project.slug, project.title);
          else label('canvases', 'design', project.slug, project.title);
        }
      }
      if (savedArtifacts.status === 'fulfilled') {
        for (const artifact of savedArtifacts.value) {
          if (!artifact.missing) label('artifacts', 'artifacts', artifact.slug, artifact.title);
        }
      }
      setSnapshot({ scope, titles });
    });
    return () => { current = false; };
  }, [root, threadId, studio, artifacts, scope, revision]);
  return snapshot?.scope === scope ? snapshot.titles : empty;
}
