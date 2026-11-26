import { isValidTimelineId } from './ids.js';
import { canonicalJson } from './plan.js';
import { sceneRevision, type Reviewed } from './storyboard-revision.js';
import {
  MAX_BEAT_CHARS, MAX_COPY_CHARS, MAX_FEEDBACK_CHARS, MAX_SCENE_CLIPS, MAX_SCENE_FEEDBACK, MAX_SCENES, MAX_STORYBOARD_CHARS,
  StoryboardError, type Storyboard, type StoryboardEdit, type StoryboardKeyframe, type StoryboardScene,
} from './storyboard-types.js';

export * from './storyboard-types.js';
export { sceneRevision, sceneStatus } from './storyboard-revision.js';

const MAX_PLANNED_FRAMES = 60 * 60 * 60;

const text = (value: unknown, max: number, what: string, allowEmpty = false): string => {
  if (typeof value !== 'string' || value.length > max || (!allowEmpty && value.trim() === '')) {
    throw new StoryboardError('invalid', `${what} must be ${allowEmpty ? '' : 'non-empty '}text up to ${max} characters.`);
  }
  return value;
};

const frames = (value: unknown): number => {
  if (!Number.isInteger(value) || (value as number) < 1 || (value as number) > MAX_PLANNED_FRAMES) {
    throw new StoryboardError('invalid', 'Planned duration must be a whole number of frames.');
  }
  return value as number;
};

const clipIds = (value: unknown): string[] => {
  if (!Array.isArray(value) || value.length > MAX_SCENE_CLIPS || new Set(value).size !== value.length ||
    !value.every((v) => typeof v === 'string' && isValidTimelineId(v))) {
    throw new StoryboardError('invalid', 'Linked clips must be unique clip ids.');
  }
  return [...value] as string[];
};

const keyframe = (value: StoryboardKeyframe): StoryboardKeyframe => {
  const ok = /^[a-f0-9]{40}$/u.test(value?.hash) && /^[a-z0-9]{1,8}$/u.test(value?.ext) &&
    /^(sr2|pr1):[a-f0-9]{16}$/u.test(value?.revision) &&
    (value.atF === undefined || (Number.isInteger(value.atF) && value.atF >= 0));
  if (!ok) throw new StoryboardError('invalid', 'Keyframe must reference a registered still and the revision it shows.');
  return { hash: value.hash, ext: value.ext, revision: value.revision, ...(value.atF !== undefined ? { atF: value.atF } : {}) };
};

function find(board: Storyboard, id: string): StoryboardScene {
  const scene = board.scenes.find((s) => s.id === id);
  if (!scene) throw new StoryboardError('not_found', `Scene "${id}" was not found.`);
  return scene;
}

function applyEdit(
  input: Storyboard | undefined,
  edit: StoryboardEdit,
  timeline: Reviewed,
  newId: () => string,
): Storyboard {
  const board: Storyboard = JSON.parse(JSON.stringify(input ?? { scenes: [] })) as Storyboard;
  switch (edit.kind) {
    case 'add': {
      if (board.scenes.length >= MAX_SCENES) throw new StoryboardError('invalid', `A storyboard holds at most ${MAX_SCENES} scenes.`);
      const id = edit.id ?? newId();
      if (!isValidTimelineId(id) || board.scenes.some((s) => s.id === id)) {
        throw new StoryboardError('invalid', `Scene id "${id}" is invalid or already in use.`);
      }
      const at = edit.at ?? board.scenes.length;
      if (!Number.isInteger(at) || at < 0 || at > board.scenes.length) throw new StoryboardError('invalid', 'Invalid scene position.');
      board.scenes.splice(at, 0, {
        id, beat: text(edit.beat, MAX_BEAT_CHARS, 'Story beat'), copy: text(edit.copy ?? '', MAX_COPY_CHARS, 'On-screen copy', true),
        plannedDurF: frames(edit.plannedDurF), clipIds: clipIds(edit.clipIds ?? []), feedback: [],
      });
      return board;
    }
    case 'update': {
      const scene = find(board, edit.id);
      const p = edit.patch;
      if (p === null || typeof p !== 'object') throw new StoryboardError('invalid', 'Scene change is invalid.');
      if (p.beat !== undefined) scene.beat = text(p.beat, MAX_BEAT_CHARS, 'Story beat');
      if (p.copy !== undefined) scene.copy = text(p.copy, MAX_COPY_CHARS, 'On-screen copy', true);
      if (p.plannedDurF !== undefined) scene.plannedDurF = frames(p.plannedDurF);
      if (p.clipIds !== undefined) scene.clipIds = clipIds(p.clipIds);
      if (p.keyframe === null) delete scene.keyframe;
      else if (p.keyframe !== undefined) {
        const still = keyframe(p.keyframe);
        if (still.revision !== sceneRevision(scene, timeline)) {
          throw new StoryboardError('stale', 'The scene changed after this still was rendered. Render it again.');
        }
        scene.keyframe = still;
      }
      return board;
    }
    case 'remove':
      find(board, edit.id);
      board.scenes = board.scenes.filter((s) => s.id !== edit.id);
      return board;
    case 'reorder': {
      const ids = edit.ids;
      if (!Array.isArray(ids) || ids.length !== board.scenes.length || new Set(ids).size !== ids.length) {
        throw new StoryboardError('invalid', 'Reorder must list every scene exactly once.');
      }
      board.scenes = ids.map((id) => find(board, id));
      return board;
    }
    case 'comment': {
      const scene = find(board, edit.id);
      if (scene.feedback.length >= MAX_SCENE_FEEDBACK) throw new StoryboardError('invalid', 'This scene has too many comments.');
      if (edit.by !== 'person' && edit.by !== 'agent') throw new StoryboardError('invalid', 'Comment author is missing.');
      const id = edit.feedbackId ?? newId();
      if (!isValidTimelineId(id) || scene.feedback.some((f) => f.id === id)) throw new StoryboardError('invalid', 'Comment id is invalid or in use.');
      scene.feedback.push({
        id, by: edit.by, text: text(edit.text, MAX_FEEDBACK_CHARS, 'Comment'),
        revision: text(edit.reviewed, 40, 'Reviewed revision'),
      });
      return board;
    }
    case 'resolve': {
      const feedback = find(board, edit.id).feedback.find((f) => f.id === edit.feedbackId);
      if (!feedback) throw new StoryboardError('not_found', `Comment "${edit.feedbackId}" was not found.`);
      if (edit.resolved === false) delete feedback.resolved;
      else feedback.resolved = true;
      return board;
    }
    case 'approve': {
      const scene = find(board, edit.id);
      if (edit.reviewed !== sceneRevision(scene, timeline)) {
        throw new StoryboardError('stale', 'This scene changed after you reviewed it. Review the latest version, then approve it.');
      }
      const seen = edit.reviewed.startsWith('sr2:') && scene.keyframe?.revision === edit.reviewed;
      scene.approval = { revision: edit.reviewed, ...(seen ? { seen } : {}) };
      return board;
    }
    case 'unapprove':
      delete find(board, edit.id).approval;
      return board;
    default:
      throw new StoryboardError('invalid', 'Storyboard change is invalid.');
  }
}

/** Applies one edit to a copy of the board. Never mutates its input. Refuses an edit that makes the board too large. */
export function applyStoryboardEdit(
  input: Storyboard | undefined,
  edit: StoryboardEdit,
  timeline: Reviewed,
  newId: () => string,
): Storyboard {
  const next = applyEdit(input, edit, timeline, newId);
  const size = canonicalJson(next).length;
  if (size > MAX_STORYBOARD_CHARS && size > canonicalJson(input ?? { scenes: [] }).length) {
    throw new StoryboardError('invalid', `The storyboard is too large (${Math.ceil(size / 1024)} of ${MAX_STORYBOARD_CHARS / 1024} KiB). Remove resolved notes or shorten scene copy first.`);
  }
  return next;
}

export function validateStoryboard(board: Storyboard): string | undefined {
  if (!Array.isArray(board?.scenes) || board.scenes.length > MAX_SCENES) return 'Storyboard has too many scenes.';
  if (canonicalJson(board).length > MAX_STORYBOARD_CHARS) return 'Storyboard is too large.';
  const seen = new Set<string>();
  for (const s of board.scenes) {
    try {
      if (!isValidTimelineId(s.id) || seen.has(s.id)) return `Invalid or duplicate scene id "${String(s.id)}".`;
      seen.add(s.id);
      text(s.beat, MAX_BEAT_CHARS, 'Story beat'); text(s.copy, MAX_COPY_CHARS, 'On-screen copy', true);
      frames(s.plannedDurF); clipIds(s.clipIds);
      if (s.keyframe !== undefined) keyframe(s.keyframe);
      if (!Array.isArray(s.feedback) || s.feedback.length > MAX_SCENE_FEEDBACK) return `Scene "${s.id}" has invalid feedback.`;
    } catch (e) {
      return e instanceof StoryboardError ? e.message : 'Invalid scene.';
    }
  }
  return undefined;
}


export function storyboardViolations(board: Storyboard | undefined): Array<{ code: 'storyboard'; message: string }> {
  const problem = board === undefined ? undefined : validateStoryboard(board);
  return problem ? [{ code: 'storyboard', message: problem }] : [];
}
