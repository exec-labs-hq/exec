import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { LibraryGenerationCard } from '../components/LibraryGenerationCard.js';

const state = vi.hoisted(() => ({ kind: 'image', url: 'blob:preview', error: false }));
vi.mock('../runtime/useGenerationPreview.js', () => ({ useGenerationPreview: () => ({ ...state, ref: { current: null } }) }));

test('image, video and audio cards render actual media controls with a separate workspace action', async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div'); document.body.append(host);
  const root = createRoot(host);
  const onOpen = vi.fn();
  const item = { id: 'gen', kind: 'generation' as const, state: 'saved' as const, locationKey: 'loc', title: 'Output.png', relativePath: 'output.png', updatedAt: 1 };
  try {
    for (const kind of ['image', 'video', 'audio']) {
      state.kind = kind;
      await act(async () => root.render(<LibraryGenerationCard item={item} location={undefined} opening={false} onOpen={onOpen} />));
      const element = host.querySelector(kind === 'image' ? 'img' : kind);
      expect(element?.getAttribute('src')).toBe('blob:preview');
      if (kind !== 'image') expect(element?.hasAttribute('controls')).toBe(true);
      expect(host.querySelector('button video,button audio')).toBeNull();
    }
    await act(async () => host.querySelector<HTMLButtonElement>('button')!.click());
    expect(onOpen).toHaveBeenCalledOnce();
  } finally { await act(async () => root.unmount()); host.remove(); }
});

test('clicking the image preview div triggers onOpen to open in workspace', async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div'); document.body.append(host);
  const root = createRoot(host);
  const onOpen = vi.fn();
  const item = { id: 'gen-img', kind: 'generation' as const, state: 'saved' as const, locationKey: 'loc', title: 'Banner.png', relativePath: 'banner.png', updatedAt: 1 };
  state.kind = 'image';
  try {
    await act(async () => root.render(<LibraryGenerationCard item={item} location={undefined} opening={false} onOpen={onOpen} />));
    const imageContainer = host.querySelector<HTMLDivElement>('div[role="button"]');
    expect(imageContainer).not.toBeNull();
    expect(imageContainer?.getAttribute('aria-label')).toBe('Preview image: Banner.png');
    expect(imageContainer?.className).toContain('aspect-video');
    expect(host.querySelector('.astryx-token')).toBeNull();
    await act(async () => imageContainer!.click());
    expect(onOpen).toHaveBeenCalledOnce();

    await act(async () => root.render(<LibraryGenerationCard item={{ ...item, state: 'draft' }} location={undefined} opening={false} onOpen={onOpen} />));
    expect(host.querySelector('.astryx-token')?.textContent).toBe('Draft');
  } finally { await act(async () => root.unmount()); host.remove(); }
});

test('a generation shows its canvas name and a caption instead of its hashed file name', async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div'); document.body.append(host);
  const root = createRoot(host);
  const item = { id: 'gen-a', kind: 'generation' as const, state: 'saved' as const, locationKey: 'loc', title: 'ab12.mp3', label: 'Launch teaser', durationMs: 42_000, relativePath: 'canvases/x/media/ab/ab12.mp3', updatedAt: 1 };
  state.kind = 'audio';
  try {
    await act(async () => root.render(<LibraryGenerationCard item={item} location={undefined} opening={false} onOpen={vi.fn()} />));
    const open = host.querySelector('button')!;
    expect(open.getAttribute('aria-label')).toBe('Open generation: Launch teaser, saved');
    expect(open.textContent).toContain('Launch teaser');
    expect(open.textContent).toContain('Audio - 0:42 - MP3');
    expect(open.textContent).not.toContain('ab12');
  } finally { await act(async () => root.unmount()); host.remove(); }
});
