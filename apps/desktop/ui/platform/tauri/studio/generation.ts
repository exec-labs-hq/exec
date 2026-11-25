import { invokeFinite } from '../client.js';
import { isBrowserPreview } from '../runtime.js';

/** The strict request of section 3 (`canvas_generate_image` without identity fields). */
export interface StudioImageRequest {
  prompt: string;
  count?: number;
  model?: string;
  params?: { resolution?: string; aspect_ratio?: string; quality?: string; seed?: number };
  refs?: string[];
  mode?: 'create' | 'edit';
  target?: string;
  near?: string;
  group?: string;
  /** Exact placement (contracts 13.9 P1): a finite document point, exclusive with target, near and group. */
  at?: { x: number; y: number };
}

export interface StudioGenerationStart {
  generationId: string;
  placeholders: string[];
  clip?: string;
}

const UNAVAILABLE = 'Canvases are unavailable in the browser preview.';

function parseStart(value: unknown, kind: 'image' | 'audio'): StudioGenerationStart {
  const record = value as { generationId?: unknown; placeholders?: unknown; clip?: unknown } | null;
  const ids = record?.placeholders;
  const clip = typeof record?.clip === 'string' && record.clip.length > 0 ? record.clip : undefined;
  if (
    typeof record?.generationId !== 'string' || !record.generationId ||
    !Array.isArray(ids) ||
    (kind === 'audio' ? ids.length !== 0 || !clip : ids.length < 1 || ids.length > 4) ||
    ids.some(id => typeof id !== 'string' || !id)
  ) throw new Error(`The ${kind} request could not start.`);
  return {
    generationId: record.generationId,
    placeholders: ids as string[],
    ...(clip ? { clip } : {}),
  };
}

/** Exactly one of a new `request` or `retry_of`, a failed generation id (contracts 13.9). */
export type StudioGenerateArgs = { project_id: string; client_id: string } & (
  | { request: StudioImageRequest; retry_of?: undefined }
  | { retry_of: string; request?: undefined }
);

function assertArgs(args: StudioGenerateArgs): void {
  const retrying = typeof args.retry_of === 'string' && args.retry_of.length > 0;
  if (retrying === (args.request !== undefined)) throw new Error('The image request could not start.');
  const at = args.request?.at;
  if (at && (!Number.isFinite(at.x) || !Number.isFinite(at.y))) throw new Error('The image request could not start.');
}

/** Starts one image generation. A retry is a new explicit call, never automatic. */
export async function studioGenerateImage(args: StudioGenerateArgs): Promise<StudioGenerationStart> {
  if (isBrowserPreview) throw new Error(UNAVAILABLE);
  assertArgs(args);
  return parseStart(await invokeFinite<unknown>('studio_generate_image', args), 'image');
}

export interface StudioAudioRequest {
  kind: 'music' | 'voice' | 'sfx';
  prompt?: string;
  text?: string;
  model?: string;
  params?: Record<string, string | number | boolean>;
  /** Settled audio clips on the current video timeline. */
  refs?: string[];
  place: { track?: string; start?: number };
}

export type StudioGenerateAudioArgs = { project_id: string; client_id: string } & (
  | { request: StudioAudioRequest; retry_of?: undefined }
  | { retry_of: string; request?: undefined }
);

export async function studioGenerateAudio(
  args: StudioGenerateAudioArgs,
): Promise<StudioGenerationStart> {
  if (isBrowserPreview) throw new Error(UNAVAILABLE);
  const retrying = typeof args.retry_of === 'string' && args.retry_of.length > 0;
  if (retrying === (args.request !== undefined) || (args.request && !args.request.place)) {
    throw new Error('The audio request could not start.');
  }
  return parseStart(await invokeFinite<unknown>('studio_generate_audio', args), 'audio');
}

export async function studioGenerationChips(args: {
  project_id: string;
  client_id: string;
  kind: 'image' | 'music' | 'voice' | 'sfx' | 'transcribe';
  model?: string | null;
  params?: Record<string, string | number | boolean>;
  set_by_person?: string[];
}): Promise<void> {
  if (isBrowserPreview) throw new Error(UNAVAILABLE);
  await invokeFinite<unknown>('studio_generation_chips', args);
}

export interface StudioTranscribeRequest {
  kind: 'transcribe';
  node?: string;
  clip?: string;
  model?: string;
  language?: string;
  to_captions?: boolean;
}

export async function studioMediaTranscribe(args: {
  project_id: string;
  client_id: string;
  request: StudioTranscribeRequest;
}): Promise<{ generationId: string }> {
  if (isBrowserPreview) throw new Error(UNAVAILABLE);
  const { node, clip } = args.request;
  if (Boolean(node) === Boolean(clip)) {
    throw new Error('Choose either a canvas layer or a timeline clip to transcribe.');
  }
  const reply = (await invokeFinite<unknown>('studio_media_transcribe', args)) as {
    generationId?: unknown;
  } | null;
  if (typeof reply?.generationId !== 'string' || !reply.generationId) {
    throw new Error('The transcription request could not start.');
  }
  return { generationId: reply.generationId };
}
