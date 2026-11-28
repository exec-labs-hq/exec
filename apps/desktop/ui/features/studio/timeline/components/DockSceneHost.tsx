import { ImportedCompositionEditor } from './ImportedCompositionEditor.js';
import type { Scene3DEditorProps } from './Scene3DEditor.js';
import { LazyScene3DEditor } from './Scene3DLazy.js';
import { SceneEditor } from './SceneEditor.js';

export function DockSceneHost(props: Scene3DEditorProps) {
  const { clip, timeline, initialFrame, scenePreview, preparingPreview, retryMotionPreview,
    canEditTimeline, assets, onBack, onDispatchOps } = props;
  if (clip.source.ext === 'motion3d') return <LazyScene3DEditor {...props} />;
  if (!clip.scene) return <ImportedCompositionEditor {...props} />;
  return (
    <SceneEditor clip={{ ...clip, scene: clip.scene }} settings={timeline.settings} initialFrame={initialFrame}
      html={scenePreview?.result?.html ?? null} planHash={scenePreview?.result?.planHash ?? 'empty'} previewError={scenePreview?.error ?? null}
      preparingPreview={!scenePreview && preparingPreview} retryMotionPreview={scenePreview ? undefined : retryMotionPreview}
      editable={canEditTimeline && !timeline.tracks.find(({ id }) => id === clip.track)?.locked}
      assets={assets} onBack={onBack} onDispatchOps={onDispatchOps} />
  );
}
