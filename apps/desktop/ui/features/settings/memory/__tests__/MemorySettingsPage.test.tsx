import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { setOssModeForTests } from '../../../../platform/oss/oss-mode.js';
import type { UseOssProvidersResult } from '../../../../platform/oss/useOssProviders.js';
import { MemorySettingsPage } from '../MemorySettingsPage.js';

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);

const mocks = vi.hoisted(() => ({
  ossResult: {
    status: null,
    loading: false,
    saving: false,
    error: null,
    refresh: async () => {},
    save: async () => null,
  } as UseOssProvidersResult,
  useMemorySettings: vi.fn((_opts?: { enabled?: boolean }) => ({
    settings: {
      version: 1 as const,
      agent_session_write_cap: 10,
      lessons_per_day: 10,
      writer_route: { candidates: [] },
    },
    error: null,
    save: async () => {},
  })),
}));

vi.mock('../../../../platform/oss/useOssProviders.js', () => ({
  useOssProviders: () => mocks.ossResult,
}));
vi.mock('../runtime/useMemorySettings.js', () => ({
  useMemorySettings: (opts?: { enabled?: boolean }) => mocks.useMemorySettings(opts),
}));

describe('MemorySettingsPage', () => {
  beforeEach(() => {
    setOssModeForTests(null);
    mocks.useMemorySettings.mockClear();
    mocks.ossResult = {
      status: null,
      loading: false,
      saving: false,
      error: null,
      refresh: async () => {},
      save: async () => null,
    };
  });

  afterEach(() => {
    setOssModeForTests(null);
  });

  it('renders the lesson writer in Commercial mode with enabled: true and does not render limit rows', () => {
    setOssModeForTests(false);
    const html = renderToStaticMarkup(createElement(MemorySettingsPage));

    expect(mocks.useMemorySettings).toHaveBeenCalledWith({ enabled: true });
    expect(html).toContain('Memory');
    expect(html).toContain('Lesson writer');
    expect(html).not.toContain('Agent writes');
    expect(html).not.toContain('Saves per chat');
    expect(html).not.toContain('Lessons per day');
    expect(html).not.toContain('Today');
  });

  it('skips memory daemon IPC (enabled: false) and renders skeleton while OSS status loads', () => {
    setOssModeForTests(true);
    mocks.ossResult = { ...mocks.ossResult, loading: true, status: null };
    const html = renderToStaticMarkup(createElement(MemorySettingsPage));

    expect(mocks.useMemorySettings).toHaveBeenCalledWith({ enabled: false });
    expect(html).toContain('Lesson writer');
    expect(html).not.toContain('OpenRouter API key required');
  });

  it('renders stopped OpenRouter API key required row and Configure in General button when unconfigured in OSS mode', async () => {
    setOssModeForTests(true);
    mocks.ossResult = {
      ...mocks.ossResult,
      loading: false,
      status: {
        ossMode: true,
        gemini: { configured: false, maskedHint: null, source: 'none' },
        openrouter: { configured: false, maskedHint: null, source: 'none' },
      },
    };
    const onOpenGeneral = vi.fn();
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);

    await act(async () => {
      root.render(createElement(MemorySettingsPage, { onOpenGeneral }));
    });
    expect(mocks.useMemorySettings).toHaveBeenCalledWith({ enabled: false });
    expect(host.textContent).toContain('OpenRouter API key required');
    expect(host.textContent).toContain('Stopped');
    const btn = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Configure in General');
    expect(btn).toBeDefined();
    await act(async () => { btn?.click(); });
    expect(onOpenGeneral).toHaveBeenCalledOnce();

    await act(async () => { root.unmount(); });
    host.remove();
  });

  it('enables useMemorySettings and renders WriterRouteGroup once OpenRouter is configured in OSS mode', () => {
    setOssModeForTests(true);
    mocks.ossResult = {
      ...mocks.ossResult,
      loading: false,
      status: {
        ossMode: true,
        gemini: { configured: false, maskedHint: null, source: 'none' },
        openrouter: { configured: true, maskedHint: '****5678', source: 'saved' },
      },
    };
    const html = renderToStaticMarkup(createElement(MemorySettingsPage));
    expect(mocks.useMemorySettings).toHaveBeenCalledWith({ enabled: true });
    expect(html).not.toContain('OpenRouter API key required');
    expect(html).toContain('Lesson writer');
  });
});
