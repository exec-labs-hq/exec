import { afterEach, expect, test, vi } from 'vitest';

const native = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: native.invoke }));

const original = Object.getOwnPropertyDescriptor(window, '__TAURI_INTERNALS__');
afterEach(() => {
  vi.resetModules();
  native.invoke.mockReset();
  if (original) Object.defineProperty(window, '__TAURI_INTERNALS__', original);
  else Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
});

test('generate calls the registered command with the exact arguments and returns the confirmed ids', async () => {
  Object.defineProperty(window, '__TAURI_INTERNALS__', { configurable: true, value: {} });
  native.invoke.mockResolvedValueOnce({ generationId: 'gen_1', placeholders: ['n1', 'n2'] });
  const { studioGenerateImage } = await import('../generation.js');
  const args = { project_id: 'cp_1', client_id: 'c1', request: { prompt: 'sunrise', count: 2 } };
  await expect(studioGenerateImage(args)).resolves.toEqual({ generationId: 'gen_1', placeholders: ['n1', 'n2'] });
  expect(native.invoke.mock.calls).toEqual([['studio_generate_image', args]]);
});

test('a reply without one to four placeholders is refused whole', async () => {
  Object.defineProperty(window, '__TAURI_INTERNALS__', { configurable: true, value: {} });
  const { studioGenerateImage } = await import('../generation.js');
  for (const bad of [null, {}, { generationId: 'g', placeholders: [] }, { generationId: 'g', placeholders: [1] },
    { generationId: '', placeholders: ['a'] }, { generationId: 'g', placeholders: ['a', 'b', 'c', 'd', 'e'] }]) {
    native.invoke.mockResolvedValueOnce(bad);
    await expect(studioGenerateImage({ project_id: 'p', client_id: 'c', request: { prompt: 'x' } })).rejects.toThrow();
  }
});

test('browser preview refuses without invoking', async () => {
  Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  const { studioGenerateImage } = await import('../generation.js');
  await expect(studioGenerateImage({ project_id: 'p', client_id: 'c', request: { prompt: 'x' } })).rejects.toThrow('browser preview');
  expect(native.invoke).not.toHaveBeenCalled();
});

test('retry calls the command with retry_of and no request, and a point travels inside the request', async () => {
  Object.defineProperty(window, '__TAURI_INTERNALS__', { configurable: true, value: {} });
  native.invoke.mockResolvedValue({ generationId: 'gen_2', placeholders: ['n1'] });
  const { studioGenerateImage } = await import('../generation.js');
  await studioGenerateImage({ project_id: 'cp_1', client_id: 'c1', retry_of: 'gen_1' });
  const at = { x: 12.5, y: -4 };
  await studioGenerateImage({ project_id: 'cp_1', client_id: 'c1', request: { prompt: 'here', at } });
  expect(native.invoke.mock.calls).toEqual([
    ['studio_generate_image', { project_id: 'cp_1', client_id: 'c1', retry_of: 'gen_1' }],
    ['studio_generate_image', { project_id: 'cp_1', client_id: 'c1', request: { prompt: 'here', at } }],
  ]);
});

test('a call with both or neither of request and retry_of is refused without invoking', async () => {
  Object.defineProperty(window, '__TAURI_INTERNALS__', { configurable: true, value: {} });
  const { studioGenerateImage } = await import('../generation.js');
  const both = { project_id: 'p', client_id: 'c', request: { prompt: 'x' }, retry_of: 'g' };
  await expect(studioGenerateImage(both as never)).rejects.toThrow();
  await expect(studioGenerateImage({ project_id: 'p', client_id: 'c' } as never)).rejects.toThrow();
  await expect(studioGenerateImage({ project_id: 'p', client_id: 'c', request: { prompt: 'x', at: { x: NaN, y: 0 } } })).rejects.toThrow();
  expect(native.invoke).not.toHaveBeenCalled();
});

test('audio generation requires a timeline receipt without Canvas placeholders', async () => {
  Object.defineProperty(window, '__TAURI_INTERNALS__', { configurable: true, value: {} });
  const { studioGenerateAudio } = await import('../generation.js');
  const args = {
    project_id: 'p',
    client_id: 'c',
    request: { kind: 'music' as const, prompt: 'Soft pads', place: { start: 12 } },
  };
  const receipt = { generationId: 'g', placeholders: [], clip: 'timeline_clip' };
  native.invoke.mockResolvedValueOnce(receipt);
  await expect(studioGenerateAudio(args)).resolves.toEqual(receipt);
  expect(native.invoke).toHaveBeenCalledWith('studio_generate_audio', args);

  for (const bad of [
    { generationId: 'g', placeholders: [] },
    { ...receipt, placeholders: ['canvas-node'] },
  ]) {
    native.invoke.mockResolvedValueOnce(bad);
    await expect(studioGenerateAudio(args)).rejects.toThrow('audio request');
  }
});
