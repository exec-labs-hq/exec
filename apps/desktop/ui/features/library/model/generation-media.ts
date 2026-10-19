export type GenerationMediaKind = 'image' | 'video' | 'audio' | 'file';

const MEDIA: Readonly<Record<string, { kind: GenerationMediaKind; mime: string }>> = {
  png: { kind: 'image', mime: 'image/png' }, jpg: { kind: 'image', mime: 'image/jpeg' },
  jpeg: { kind: 'image', mime: 'image/jpeg' }, webp: { kind: 'image', mime: 'image/webp' },
  gif: { kind: 'image', mime: 'image/gif' }, avif: { kind: 'image', mime: 'image/avif' },
  mp4: { kind: 'video', mime: 'video/mp4' }, webm: { kind: 'video', mime: 'video/webm' },
  mov: { kind: 'video', mime: 'video/quicktime' }, mp3: { kind: 'audio', mime: 'audio/mpeg' },
  wav: { kind: 'audio', mime: 'audio/wav' }, ogg: { kind: 'audio', mime: 'audio/ogg' },
  m4a: { kind: 'audio', mime: 'audio/mp4' }, flac: { kind: 'audio', mime: 'audio/flac' },
};

export function generationMedia(name: string): { kind: GenerationMediaKind; mime: string } {
  return MEDIA[name.split('.').at(-1)?.toLowerCase() ?? ''] ?? { kind: 'file', mime: 'application/octet-stream' };
}
