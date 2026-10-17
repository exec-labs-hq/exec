import { EventEmitter } from 'node:events';
import type { BrowserContext, Page } from '@playwright/test';
import { describe, expect, it } from 'vitest';
import { PlaywrightTauriHost } from '../host/tauri-host.js';
import { wireContextToTauriHost } from '../fixtures/test.js';

class Context extends EventEmitter {
  routeHandler!: (route: any) => Promise<void>;
  pages(): Page[] { return []; }
  async addInitScript() {}
  async exposeBinding() {}
  async route(_pattern: string, handler: Context['routeHandler']) { this.routeHandler = handler; }
  async routeWebSocket() {}
}

async function request(url: string, bytes?: Buffer, range?: string) {
  const context = new Context();
  const host = new PlaywrightTauriHost();
  if (bytes) host.studio.resolveMediaBytes = async () => bytes;
  const unexpectedRequests: string[] = [];
  let result: any;
  await wireContextToTauriHost(context as unknown as BrowserContext, host, [], {
    baseURL: 'http://127.0.0.1:4173', unexpectedRequests,
  });
  try {
    await context.routeHandler({
      request: () => ({ url: () => url, method: () => 'GET', headers: () => ({ range }) }),
      fulfill: async (response: unknown) => { result = response; },
      continue: async () => { result = 'continued'; },
      abort: async () => { result = 'aborted'; },
    });
    return { result, unexpectedRequests };
  } finally { await host.dispose(); }
}

const media = 'http://127.0.0.1:4173/__exec_studio_media__/p1/' + 'a'.repeat(40) + '.png';
describe('network policy and native media ranges', () => {
  it('rejects wrong-port localhost and records unexpected requests', async () => {
    const { result, unexpectedRequests } = await request('http://127.0.0.1:9999/secret');
    expect(result).toBe('aborted');
    expect(unexpectedRequests).toEqual(['http://127.0.0.1:9999/secret']);
  });
  it('never treats an external media-shaped URL as a local capability', async () => {
    const { result } = await request(media.replace('127.0.0.1:4173', 'evil.test'), Buffer.from('secret'));
    expect(result).toBe('aborted');
  });
  it.each([
    [undefined, 200, '0123456789', undefined],
    ['bytes=2-4', 206, '234', 'bytes 2-4/10'],
    ['bytes=7-', 206, '789', 'bytes 7-9/10'],
    ['bytes=-3', 206, '789', 'bytes 7-9/10'],
    ['bytes=99-100', 200, '0123456789', undefined],
    ['bytes=6-3', 200, '0123456789', undefined],
  ])('serves native range %s', async (range, status, body, contentRange) => {
    const { result } = await request(media, Buffer.from('0123456789'), range);
    expect(result.status).toBe(status);
    expect(result.body.toString()).toBe(body);
    expect(result.headers['Accept-Ranges']).toBe('bytes');
    expect(result.headers['Content-Length']).toBe(String(body.length));
    expect(result.headers['Content-Range']).toBe(contentRange);
  });
  it('caps both un-ranged and explicitly ranged media at 8MiB', async () => {
    const bytes = Buffer.alloc(8 * 1024 * 1024 + 100, 7);
    for (const range of [undefined, 'bytes=1-']) {
      const { result } = await request(media, bytes, range);
      expect(result.status).toBe(206);
      expect(result.body.length).toBe(8 * 1024 * 1024);
    }
  });
});

it('matches native u64 parsing before clamping range bounds', async () => {
  const bytes = Buffer.from('0123456789');
  expect((await request(media, bytes, 'bytes=0-18446744073709551615')).result.status).toBe(206);
  expect((await request(media, bytes, 'bytes=0-18446744073709551616')).result.status).toBe(200);
  expect((await request(media, bytes, 'bytes=-18446744073709551616')).result.status).toBe(200);
});

it.each([
  ['http://127.0.0.1:4173/auth/', 'auth'],
  ['http://127.0.0.1:4173/console.html?browser_label=browser-7', 'browser-7'],
])('registers an already-open page using its current window label: %s', async (url, label) => {
  const context = new Context();
  const page = new EventEmitter() as any;
  const messages: unknown[] = [];
  page.url = () => url;
  page.isClosed = () => false;
  page.evaluate = async (_fn: unknown, value: unknown) => { messages.push(value); };
  context.pages = () => [page];
  const host = new PlaywrightTauriHost();
  try {
    await wireContextToTauriHost(context as unknown as BrowserContext, host, []);
    await host.sendChannelMessage(label, '__CHANNEL__:1', 0, 'message');
    expect(messages).toHaveLength(1);
  } finally { await host.dispose(); }
});
