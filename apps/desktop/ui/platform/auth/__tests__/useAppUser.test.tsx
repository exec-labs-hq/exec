import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const clerkMocks = vi.hoisted(() => ({
  useUser: vi.fn(),
}));

vi.mock('@clerk/react', () => ({
  useUser: clerkMocks.useUser,
}));

import { SidebarAccountButton } from '../../../features/navigation/sidebar/SidebarAccountButton.js';
import { setOssModeForTests } from '../../oss/oss-mode.js';
import {
  OSS_LOCAL_USER,
  OSS_LOCAL_USER_ID,
  OssUserProvider,
  useAppUser,
  type UseAppUserReturn,
} from '../useAppUser.js';

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  setOssModeForTests(null);
  clerkMocks.useUser.mockReset();
  clerkMocks.useUser.mockReturnValue({
    isLoaded: true,
    isSignedIn: true,
    user: {
      id: 'user_commercial123',
      firstName: 'Ada',
      fullName: 'Ada Lovelace',
      username: 'ada',
      primaryEmailAddress: { emailAddress: 'ada@example.com' },
      hasImage: false,
      imageUrl: '',
    },
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  document.body.querySelectorAll('[role="menu"], [role="dialog"]').forEach((node) => node.remove());
  setOssModeForTests(null);
  vi.unstubAllEnvs();
});

test('delegates to Clerk useUser in Commercial mode', async () => {
  let result: UseAppUserReturn | null = null;
  function Probe(): null {
    result = useAppUser();
    return null;
  }

  await act(async () => {
    root.render(<Probe />);
  });

  expect(clerkMocks.useUser).toHaveBeenCalledOnce();
  expect(result).toMatchObject({
    isLoaded: true,
    isSignedIn: true,
    user: { id: 'user_commercial123', fullName: 'Ada Lovelace' },
  });
});

test('returns OSS_LOCAL_USER (user_osslocal) without calling Clerk useUser in OSS mode', async () => {
  vi.stubEnv('VITE_EXEC_OSS_MODE', 'true');
  clerkMocks.useUser.mockImplementation(() => {
    throw new Error('Clerk useUser must never be called in OSS mode');
  });

  let result: UseAppUserReturn | null = null;
  function Probe(): null {
    result = useAppUser();
    return null;
  }

  await act(async () => {
    root.render(<Probe />);
  });

  expect(clerkMocks.useUser).not.toHaveBeenCalled();
  expect(OSS_LOCAL_USER_ID).toBe('user_osslocal');
  expect(result).toEqual({
    isLoaded: true,
    isSignedIn: true,
    user: OSS_LOCAL_USER,
  });
});

test('OssUserProvider supplies local identity without invoking Clerk', async () => {
  clerkMocks.useUser.mockImplementation(() => {
    throw new Error('Clerk useUser must not run inside OssUserProvider');
  });

  let result = null as UseAppUserReturn | null;
  function Probe(): null {
    result = useAppUser();
    return null;
  }

  await act(async () => {
    root.render(
      <OssUserProvider value={OSS_LOCAL_USER}>
        <Probe />
      </OssUserProvider>,
    );
  });

  expect(clerkMocks.useUser).not.toHaveBeenCalled();
  expect(result?.user?.id).toBe('user_osslocal');
});

test('SidebarAccountButton and AccountPopoverMenu render Local workspace + Open-source mode in OSS mode', async () => {
  setOssModeForTests(true);
  const onOpenSettings = vi.fn();

  await act(async () => {
    root.render(<SidebarAccountButton onOpenSettings={onOpenSettings} />);
  });

  expect(host.textContent).toContain('Local workspace');
  await act(async () => {
    host.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')?.click();
  });

  const menu = document.body.querySelector('[role="menu"]');
  expect(menu?.textContent).toContain('Local workspace');
  expect(menu?.textContent).toContain('Open-source mode');

  const settingsItem = Array.from(document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
    .find((el) => el.textContent?.includes('Settings'));
  expect(settingsItem).toBeDefined();
  await act(async () => {
    settingsItem?.click();
  });
  expect(onOpenSettings).toHaveBeenCalledOnce();
});

test('flipping the OSS override between renders never changes which hooks one component calls', async () => {
  clerkMocks.useUser.mockReturnValue({
    isLoaded: true,
    isSignedIn: true,
    user: { id: 'user_commercial123', firstName: 'Ada', fullName: 'Ada Lovelace', username: null, primaryEmailAddress: null, hasImage: false, imageUrl: '' },
  });
  let result: UseAppUserReturn | null = null;
  function Probe(): null {
    result = useAppUser();
    return null;
  }

  setOssModeForTests(false);
  await act(async () => { root.render(<Probe />); });
  expect(clerkMocks.useUser).toHaveBeenCalledTimes(1);

  // Without the latch, this render would skip the Clerk hook and React would throw on the order change.
  setOssModeForTests(true);
  await act(async () => { root.render(<Probe />); });
  expect(clerkMocks.useUser).toHaveBeenCalledTimes(2);
  expect(result).toMatchObject({ user: { id: 'user_commercial123' } });
  setOssModeForTests(null);
});
