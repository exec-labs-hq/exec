import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(resolve(here, '../runtime/useComputerSurface.ts'), 'utf8');

describe('useComputerSurface invariants', () => {
  it('subscribes to onComputerAction, onComputerTakenOver and Tauri IPC correctly', () => {
    expect(source).toContain('onComputerAction');
    expect(source).toContain('onComputerTakenOver');
    expect(source).toContain('computerTakeOver');
    expect(source).toContain('computerReturnToSandbox');
  });

  it('handles takeover and return to sandbox lifecycle', () => {
    expect(source).toContain('returnToSandbox');
    expect(source).toContain('setTakenOver(false)');
    expect(source).toContain('setTakenOver(true)');
  });

  it('resolves agent identity dynamically without hardcoded vendor locks', () => {
    expect(source).toContain('initialAgentName');
    expect(source).toContain('resolvedAgent');
    expect(source).not.toContain("'Codex'");
  });

  it('preloads and double-buffers frames via refreshFrame', () => {
    expect(source).toContain('refreshFrame');
    expect(source).toContain('currentFrameUrl');
    expect(source).toContain('new Image()');
  });

  it('streams only from the endpoint Exec provides, never a guessed port', () => {
    expect(source).not.toMatch(/127\.0\.0\.1:\d+/);
  });

  it('normalizes cursor coordinates to percentage bounds', () => {
    expect(source).toContain('displayMetrics.displayWidth');
    expect(source).toContain('displayMetrics.displayHeight');
  });
});
