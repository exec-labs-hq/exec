import { expect, test } from 'vitest';
import { generationCaption, generationMedia } from '../generation-media.js';

// Every extension a canvas can record for generated media needs a preview kind, or its card shows no player.
test.each([
  ['a.png', 'image'], ['a.jpeg', 'image'], ['a.webp', 'image'], ['a.gif', 'image'],
  ['a.mp4', 'video'], ['a.mov', 'video'], ['a.m4v', 'video'],
  ['a.m4a', 'audio'], ['a.mp3', 'audio'], ['a.wav', 'audio'], ['a.aac', 'audio'], ['A.AIFF', 'audio'],
])('%s previews as %s', (name, kind) => {
  const media = generationMedia(name);
  expect(media.kind).toBe(kind);
  expect(media.mime.startsWith(`${kind}/`)).toBe(true);
});

test('an unknown extension is a plain file', () => {
  expect(generationMedia('notes.txt')).toEqual({ kind: 'file', mime: 'application/octet-stream' });
});

test('the caption says what a generation is, how long it runs, and its format', () => {
  expect(generationCaption('x/a1.mp3', 42_000)).toBe('Audio - 0:42 - MP3');
  expect(generationCaption('x/a1.mp4', 125_400)).toBe('Video - 2:05 - MP4');
  expect(generationCaption('x/a1.png')).toBe('Image - PNG');
});
