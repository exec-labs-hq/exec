import { useEffect, useRef, useState } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { TextArea } from '@astryxdesign/core/TextArea';
import { TextInput } from '@astryxdesign/core/TextInput';
import type { Fps, SceneStatus, StoryboardScene } from 'exec-video/model';
import { studioMediaPreviewSource } from '../../../../../platform/tauri/studio/media.js';
import { buildAskAgentScenePrompt } from '../../model/storyboard-prompt.js';
import { sceneFrame } from '../../model/storyboard-ui.js';
import { showErrorToast } from '../../../../../components/toast.js';

/** The selected scene: edit its beat and copy, link the selected clips, leave a note, or send it to the agent. */
export function StoryboardSceneDetail({ projectId, scene, status, fps, playheadFrame, selectedClipIds, clipTypes, rendering, renderBusy, onUpdate, onComment, onResolve, onRemove, onCompose, onRenderStill }: {
  readonly projectId: string; readonly scene: StoryboardScene; readonly status: SceneStatus; readonly fps: Fps; readonly playheadFrame: number;
  readonly selectedClipIds: readonly string[]; readonly clipTypes: ReadonlyMap<string, string>;
  readonly rendering: boolean; readonly renderBusy: boolean;
  readonly onUpdate: (patch: { beat?: string; copy?: string; clipIds?: string[] }) => void;
  /** Resolves true once the note is saved. */
  readonly onComment: (text: string) => Promise<boolean>; readonly onResolve: (feedbackId: string, resolved: boolean) => void;
  readonly onRemove: () => void; readonly onRenderStill?: (() => Promise<void>) | undefined; readonly onCompose?: ((prompt: string) => void) | undefined;
}) {
  const [beat, setBeat] = useState(scene.beat);
  const [copy, setCopy] = useState(scene.copy);
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  useEffect(() => { setBeat(scene.beat); setCopy(scene.copy); }, [scene.beat, scene.copy]);
  // A note being typed survives edits that arrive for this scene. It is cleared only when another scene is chosen.
  useEffect(() => { setNote(''); }, [scene.id]);
  const ask = (text?: string) => onCompose?.(buildAskAgentScenePrompt({ projectId, scene, status, clipTypes, frame: sceneFrame(status, playheadFrame), fps, note: text }));
  const keep = async (text: string, mine: object): Promise<boolean> => {
    const ok = await onComment(text).catch(() => false);
    if (!ok && scope.current === mine) showErrorToast("Couldn't save your note. It is still here, so try again.", 'storyboard:note');
    return ok;
  };
  // One save at a time. A save belongs to the project and scene it started in; its result is dropped if either changed.
  const scope = useRef({ projectId, sceneId: scene.id, saving: false });
  useEffect(() => { scope.current = { projectId, sceneId: scene.id, saving: false }; setSaving(false); }, [projectId, scene.id]);
  const submit = async (openDraft: boolean) => {
    const mine = scope.current;
    const text = note.trim();
    if (!text || mine.saving) return;
    mine.saving = true; setSaving(true);
    const ok = await keep(text, mine);
    if (scope.current !== mine) return;
    mine.saving = false; setSaving(false);
    if (!ok) return;
    // Clear only what was submitted. Anything typed while saving stays.
    setNote((now) => (now.startsWith(note) ? now.slice(note.length) : now));
    if (openDraft) ask(text);
  };
  const noteEmpty = note.trim() === '' || saving;
  const stillUrl = status.keyframe && ['png', 'jpg', 'jpeg', 'webp', 'gif'].includes(status.keyframe.ext)
    ? studioMediaPreviewSource(projectId, status.keyframe.hash, status.keyframe.ext as 'png') : null;
  const link = selectedClipIds.filter((id) => !scene.clipIds.includes(id));
  return (
    <section aria-label={`Scene ${scene.beat}`} className="flex min-h-0 flex-col gap-2 border-t border-border p-3">
      {onRenderStill && (
        <div className="flex flex-col gap-1.5">
          {stillUrl && status.keyframe && (
            <figure className="m-0 overflow-hidden rounded-sm border border-border">
              <img src={stillUrl} alt={`Frame ${status.keyframe.atF ?? ''} of ${scene.beat}`} data-current={status.keyframe.current} className="block w-full" />
              <figcaption className="px-2 py-1 type-hint text-muted-foreground">
                {status.keyframe.current ? 'Rendered still of this version' : 'Still is from an earlier version'}
              </figcaption>
            </figure>
          )}
          <Button label={status.keyframe?.current ? 'Render again' : 'Render still'} size="sm" variant="secondary" isLoading={rendering}
            isDisabled={status.actual === undefined || renderBusy} onClick={() => { void onRenderStill(); }} />
        </div>
      )}
      <TextInput label="Story beat" value={beat} onChange={setBeat} onBlur={() => beat.trim() && beat !== scene.beat && onUpdate({ beat })} />
      <TextInput label="On-screen copy" value={copy} onChange={setCopy} onBlur={() => copy !== scene.copy && onUpdate({ copy })} />
      <div className="flex flex-wrap items-center gap-1.5">
        <Button label={link.length > 0 ? `Link ${link.length} selected` : 'Select clips to link'} size="sm" variant="secondary" isDisabled={link.length === 0}
          onClick={() => onUpdate({ clipIds: [...scene.clipIds, ...link] })} />
        {scene.clipIds.length > 0 && <Button label="Unlink all" size="sm" variant="secondary" onClick={() => onUpdate({ clipIds: [] })} />}
        <Button label="Remove scene" size="sm" variant="secondary" onClick={onRemove} />
      </div>
      {status.feedback.length > 0 && (
        <ul aria-label="Notes" className="divide-rows rounded-sm border border-border">
          {status.feedback.map((f) => (
            <li key={f.id} data-outdated={f.outdated} className="flex items-start gap-2 px-2 py-1.5 type-caption">
              <span className={`min-w-0 flex-1 break-words ${f.resolved ? 'text-muted-foreground line-through' : 'text-foreground'}`}>{f.text}</span>
              {f.outdated && <span className="shrink-0 type-hint text-muted-foreground">Before the latest change</span>}
              <button type="button" onClick={() => onResolve(f.id, !f.resolved)} className="shrink-0 cursor-pointer type-hint text-muted-foreground interactive-surface hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                {f.resolved ? 'Reopen' : 'Resolve'}
              </button>
            </li>
          ))}
        </ul>
      )}
      <TextArea label="Note on this scene" value={note} onChange={setNote} placeholder="Keep the zoom, pan right after the click" />
      <div className="flex items-center gap-1.5">
        <Button label="Save note" size="sm" variant="secondary" isDisabled={noteEmpty} onClick={() => { void submit(false); }} />
        {onCompose && <Button label="Save and open draft" size="sm" variant="primary" isDisabled={noteEmpty} onClick={() => { void submit(true); }} />}
        {onCompose && <Button label="Open draft" size="sm" variant="secondary" onClick={() => ask()} />}
      </div>
    </section>
  );
}
