export type MediaKind = 'image' | 'video' | 'audio';

export const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'webp', 'gif'] as const;
export const VIDEO_EXTENSIONS = ['mp4', 'mov', 'm4v'] as const;
export const AUDIO_EXTENSIONS = ['m4a', 'mp3', 'wav', 'aac', 'aiff'] as const;
export const MEDIA_EXTENSIONS = [
  ...IMAGE_EXTENSIONS,
  ...VIDEO_EXTENSIONS,
  ...AUDIO_EXTENSIONS,
] as const;

export const MAX_IMAGE_BYTES = 100 * 1024 * 1024;
export const MAX_AUDIO_BYTES = 512 * 1024 * 1024;
export const MAX_VIDEO_BYTES = 8 * 1024 * 1024 * 1024;

const IMAGE_SET = new Set<string>(IMAGE_EXTENSIONS);
const VIDEO_SET = new Set<string>(VIDEO_EXTENSIONS);
const AUDIO_SET = new Set<string>(AUDIO_EXTENSIONS);
const ALL_SET = new Set<string>(MEDIA_EXTENSIONS);

export function mediaKindForExt(ext: string): MediaKind | undefined {
  if (IMAGE_SET.has(ext)) return 'image';
  if (VIDEO_SET.has(ext)) return 'video';
  if (AUDIO_SET.has(ext)) return 'audio';
  return undefined;
}

export function maxBytesForMediaKind(kind: MediaKind): number {
  switch (kind) {
    case 'image':
      return MAX_IMAGE_BYTES;
    case 'audio':
      return MAX_AUDIO_BYTES;
    case 'video':
      return MAX_VIDEO_BYTES;
  }
}

export function mediaRelativePath(hash: string, ext: string): string {
  if (!/^[a-f0-9]{40}$/.test(hash) || !ALL_SET.has(ext)) {
    throw new Error('Invalid project media reference');
  }
  return `media/${hash.slice(0, 2)}/${hash}.${ext}`;
}
