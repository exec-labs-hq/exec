import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { setOssModeForTests } from '../../../platform/oss/oss-mode.js';
import { ExecBrandHeader } from '../components/ExecBrandHeader.js';

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);

describe('ExecBrandHeader', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    setOssModeForTests(null);
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => { root.unmount(); });
    host.remove();
    setOssModeForTests(null);
  });

  it('renders Free Plan and Upgrade plan button in Commercial mode', async () => {
    setOssModeForTests(false);
    const onOpenProfile = vi.fn();
    await act(async () => { root.render(<ExecBrandHeader onOpenProfile={onOpenProfile} />); });
    expect(host.textContent).toContain('Free Plan');
    expect(host.textContent).toContain('Upgrade plan');
    expect(host.textContent).not.toContain('Open-source mode');
    await act(async () => { host.querySelector('button')?.click(); });
    expect(onOpenProfile).toHaveBeenCalledOnce();
  });

  it('renders Open-source mode subtitle without plan upsell in OSS mode', async () => {
    setOssModeForTests(true);
    const onOpenProfile = vi.fn();
    await act(async () => { root.render(<ExecBrandHeader onOpenProfile={onOpenProfile} />); });
    expect(host.textContent).toContain('Open-source mode');
    expect(host.textContent).not.toContain('Free Plan');
    expect(host.textContent).not.toContain('Upgrade plan');
    expect(host.querySelector('button')).toBeNull();
  });
});
