export type GenerationMediaKind = 'image' | 'video' | 'audio' | 'file';

const MEDIA: Readonly<Record<string, { kind: GenerationMediaKind; mime: string }>> = {
  png: { kind: 'image', mime: 'image/png' }, jpg: { kind: 'image', mime: 'image/jpeg' },
  jpeg: { kind: 'image', mime: 'image/jpeg' }, webp: { kind: 'image', mime: 'image/webp' },
  gif: { kind: 'image', mime: 'image/gif' }, avif: { kind: 'image', mime: 'image/avif' },
  mp4: { kind: 'video', mime: 'video/mp4' }, webm: { kind: 'video', mime: 'video/webm' },
  mov: { kind: 'video', mime: 'video/quicktime' }, m4v: { kind: 'video', mime: 'video/x-m4v' },
  mp3: { kind: 'audio', mime: 'audio/mpeg' }, aac: { kind: 'audio', mime: 'audio/aac' },
  aiff: { kind: 'audio', mime: 'audio/aiff' },
  wav: { kind: 'audio', mime: 'audio/wav' }, ogg: { kind: 'audio', mime: 'audio/ogg' },
  m4a: { kind: 'audio', mime: 'audio/mp4' }, flac: { kind: 'audio', mime: 'audio/flac' },
};

export function generationMedia(name: string): { kind: GenerationMediaKind; mime: string } {
  return MEDIA[name.split('.').at(-1)?.toLowerCase() ?? ''] ?? { kind: 'file', mime: 'application/octet-stream' };
}

const KIND_NAME: Readonly<Record<GenerationMediaKind, string>> = {
  image: 'Image', video: 'Video', audio: 'Audio', file: 'File',
};

function clock(durationMs: number): string {
  const seconds = Math.round(durationMs / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

/** The line under a generation's name: what it is, how long it runs, and its format, e.g. "Audio - 0:42 - MP3". */
export function generationCaption(fileName: string, durationMs?: number): string {
  const format = fileName.split('.').at(-1)?.toUpperCase();
  return [KIND_NAME[generationMedia(fileName).kind], durationMs ? clock(durationMs) : null, format].filter(Boolean).join(' - ');
}
