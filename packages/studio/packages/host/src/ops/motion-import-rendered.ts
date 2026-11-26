import { mkdir } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { MAX_DURATION_SEC, isSupportedFps, msToFrames, type Fps } from 'exec-video/model';
import { safeParse } from 'valibot';
import { HostError } from '../errors';
import { mediaRegisterArgs } from '../media-schema';
import { loadSession } from '../session-load';
import { registerMedia } from './media';
import { createProject } from './project';
import { verifyDirectoryIdentity } from './project-admission';
import { editTimelineOp } from './timeline';

interface RenderedMotionImport {
  stageDirectory: string;
  title: string;
  media: Record<string, unknown>;
}

/** The native importer has already installed and probed the exact private media blob. */
export async function prepareRenderedMotionImport(
  input: RenderedMotionImport,
  deadline: number,
  isStopping: () => boolean = () => false,
) {
  const checkLive = () => {
    if (isStopping()) throw new HostError('unavailable', 'Canvas is closing.');
    if (Date.now() >= deadline) throw new HostError('timeout', 'The motion import timed out.');
  };
  const invalid = () => new HostError('invalid_arguments', 'The rendered video could not be imported.');
  const { stageDirectory, title } = input;
  if (!isAbsolute(stageDirectory) || !title.trim() || title.length > 256) throw invalid();
  const [projectDir, wiringDir, blobDir] = ['project', 'wiring', 'blobs'].map((name) => join(stageDirectory, name));
  checkLive();
  await verifyDirectoryIdentity(stageDirectory);
  await verifyDirectoryIdentity(projectDir);
  await Promise.all([mkdir(wiringDir), mkdir(blobDir)]);
  const { projectId } = await createProject(projectDir, title);
  const validated = safeParse(mediaRegisterArgs, { ...input.media, projectId });
  if (!validated.success) throw invalid();
  const media = validated.output;
  const { width, height, durationMs } = media;
  if (
    media.kind !== 'video' || media.ext !== 'mp4' || media.bytes <= 0
    || !width || !height || !durationMs || durationMs > MAX_DURATION_SEC * 1000
  ) throw invalid();
  const fps: Fps = isSupportedFps(media.fps) ? media.fps : 30;
  const canvasDimension = (value: number) => Math.min(3840, Math.max(240, Math.round(value / 2) * 2));
  const scale = Math.min(1, 3840 / Math.max(width, height));
  const session = await loadSession(projectDir, wiringDir, blobDir, () => undefined);
  let saved = false;
  try {
    session.requestDeadline = deadline;
    checkLive();
    await session.preview.close(true);
    await registerMedia(session, media);
    const result = await editTimelineOp(session, {
      actor: 'agent:motion-import',
      ops: [
        { op: 'settings', width: canvasDimension(width * scale), height: canvasDimension(height * scale), fps },
        { op: 'track_add', id: 'rendered', kind: 'video', name: 'Video' },
        {
          op: 'place', track: 'rendered', start: 0,
          clip: {
            type: 'media', mediaKind: 'video', name: title, fit: 'contain', dur: Math.max(1, msToFrames(durationMs, fps)),
            src: { hash: media.hash, ext: media.ext, w: width, h: height, durationMs, hasAudio: media.hasAudio },
          },
        },
      ],
    });
    if ('error' in result) throw invalid();
    checkLive();
    saved = true;
    return { kind: 'project' as const, projectId, title };
  } finally {
    await session.dispose(!saved);
  }
}
