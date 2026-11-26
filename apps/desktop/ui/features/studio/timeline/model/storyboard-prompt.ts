import type { Fps, SceneStatus, StoryboardScene } from 'exec-video/model';
import { formatTimecode } from './time-format.js';

const GUIDE = "the video guide's storyboard.md";

/** Which storyboard.md procedure applies to this scene, from the clips it links. */
export function revisionSteps(scene: StoryboardScene, clipTypes: ReadonlyMap<string, string> = new Map()): string[] {
  const types = new Set(scene.clipIds.flatMap((id) => (clipTypes.has(id) ? [clipTypes.get(id)!] : [])));
  if (types.size === 0) {
    return [
      `This scene has no clips yet. Follow "Revise a plan-only scene" in ${GUIDE}.`,
      'Read the plan with video_timeline_read {include: ["storyboard"]} and change only its beat, copy or planned length with one storyboard update. Do not place clips.',
    ];
  }
  const steps: string[] = [];
  if (types.has('motion')) {
    steps.push(
      `For its motion clips follow "Revise a motion clip" in ${GUIDE}.`,
      'Read each with video_timeline_read {clip, source: true} and save with video_motion_write using the version you read as expected_version. If a save reports edits that would be lost, tell me which and ask before using allow_discard.',
    );
  }
  if ([...types].some((t) => t !== 'motion')) {
    steps.push(
      `For its media clips follow "Revise a media clip" in ${GUIDE}.`,
      'Change framing, speed or fit with one set op, or swap the picture with replace_source and keepTrim using media already in the project. If the right picture is missing, ask me to add it with the media picker. Keep start and duration.',
    );
  }
  return steps;
}

/**
 * The agent's brief for one scene: which project, scene, clips and frame, the revision the person was looking at,
 * the notes to act on, and the storyboard.md procedure that matches what the scene is made of.
 */
export function buildAskAgentScenePrompt(input: {
  readonly projectId: string; readonly scene: StoryboardScene; readonly status: SceneStatus;
  /** The type of each linked clip that exists, by id. */
  readonly clipTypes?: ReadonlyMap<string, string> | undefined;
  readonly frame: number; readonly fps: Fps; readonly note?: string | undefined;
}): string {
  const { projectId, scene, status, frame, fps, note, clipTypes } = input;
  const beat = scene.beat.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').replace(/\s+/g, ' ').trim();
  const clips = scene.clipIds.length > 0 ? scene.clipIds.join(', ') : 'none yet';
  const notes = [...(note ? [note] : []), ...status.feedback.filter((f) => !f.resolved && !f.outdated).map((f) => f.text)];
  const unique = [...new Set(notes)];
  return [
    `Revise storyboard scene "${beat}" (project ${projectId}, scene id ${scene.id}, clip ids ${clips}).`,
    `I reviewed revision ${status.revision} at frame ${frame} (${formatTimecode(frame, fps)}).`,
    ...(unique.length > 0 ? ['Notes:', ...unique.map((text) => `- ${text}`)] : []),
    ...revisionSteps(scene, clipTypes),
    'Change only this scene. Keep every other scene as it is. Do not approve the scene; I will review it.',
    ...(scene.clipIds.length > 0 ? ['Check the result with video_timeline_look at that time.'] : []),
    'My request: ',
  ].join('\n');
}
