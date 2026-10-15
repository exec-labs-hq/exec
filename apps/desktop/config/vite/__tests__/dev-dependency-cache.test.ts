import { describe, expect, test } from 'vitest';
import type { ViteDevServer } from 'vite';
import { devDependencyRevalidation, isOptimizedDependencyRequest } from '../dev-dependency-cache.js';

type Middleware = (request: { url?: string }, response: FakeResponse, next: () => void) => void;
interface FakeResponse { headers: Map<string, unknown>; setHeader: (name: string, value: unknown) => void }

function serve(url: string): FakeResponse {
  const plugin = devDependencyRevalidation();
  let middleware!: Middleware;
  const configureServer = plugin.configureServer as (server: ViteDevServer) => void;
  configureServer({ middlewares: { use: (fn: Middleware) => { middleware = fn; } } } as unknown as ViteDevServer);
  const headers = new Map<string, unknown>();
  const response: FakeResponse = { headers, setHeader: (name, value) => void headers.set(name, value) };
  middleware({ url }, response, () => {
    // Vite's own transform middleware, which marks dependencies immutable.
    response.setHeader('Cache-Control', 'max-age=31536000,immutable');
    response.setHeader('Etag', 'W/"abc"');
  });
  return response;
}

describe('devDependencyRevalidation', () => {
  test('recognises pre-bundled dependency requests', () => {
    expect(isOptimizedDependencyRequest('/@fs/x/node_modules/.vite/deps/chunk-A.js?v=03a66ef2')).toBe(true);
    expect(isOptimizedDependencyRequest('/chunk-A.js?v=03a66ef2')).toBe(true);
    expect(isOptimizedDependencyRequest('/app/console/entry.tsx?t=1791')).toBe(false);
    expect(isOptimizedDependencyRequest(undefined)).toBe(false);
  });

  test('replaces the one-year immutable header with revalidation and keeps the ETag', () => {
    const response = serve('/@fs/x/node_modules/.vite/deps/@clerk_react.js?v=03a66ef2');
    expect(response.headers.get('Cache-Control')).toBe('no-cache');
    expect(response.headers.get('Etag')).toBe('W/"abc"');
  });

  test('leaves every other response alone', () => {
    const response = serve('/app/console/entry.tsx');
    expect(response.headers.get('Cache-Control')).toBe('max-age=31536000,immutable');
  });

  test('only applies to the dev server', () => {
    expect(devDependencyRevalidation().apply).toBe('serve');
  });
});
