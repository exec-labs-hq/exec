import * as clerkReact from '@clerk/react';
import { createContext, useContext } from 'react';

import { useLatchedOssMode } from '../oss/oss-mode.js';

export const OSS_LOCAL_USER_ID = 'user_osslocal' as const;

export interface AppUserEmailVerification {
  status: string | null;
}

export interface AppUserEmailAddress {
  emailAddress: string;
  verification?: AppUserEmailVerification | null;
}

export interface AppUser {
  id: string;
  firstName: string | null;
  lastName?: string | null;
  fullName: string | null;
  username: string | null;
  primaryEmailAddress: AppUserEmailAddress | null;
  hasImage: boolean;
  imageUrl: string;
}

export type UseAppUserReturn =
  | { isLoaded: false; isSignedIn: undefined; user: undefined }
  | { isLoaded: true; isSignedIn: false; user: null }
  | { isLoaded: true; isSignedIn: true; user: AppUser };

export const OSS_LOCAL_USER: AppUser = {
  id: OSS_LOCAL_USER_ID,
  firstName: null,
  lastName: null,
  fullName: 'Local workspace',
  username: 'local',
  primaryEmailAddress: null,
  hasImage: false,
  imageUrl: '',
};

const OssUserContext = createContext<AppUser | null>(null);

export const OssUserProvider = OssUserContext.Provider;

/**
 * Unified user hook across Commercial (Clerk) and Open-Source Mode.
 * In OSS mode (or inside `OssUserProvider`), returns `OSS_LOCAL_USER` without calling Clerk.
 * In Commercial mode, delegates directly to Clerk's `useUser()` so existing behavior and mocks stay identical.
 */
export function useAppUser(): UseAppUserReturn {
  const ossContextUser = useContext(OssUserContext);
  // Latched so a component never switches between the Clerk hook and no Clerk hook across renders.
  const ossMode = useLatchedOssMode();
  if (ossContextUser !== null || ossMode) {
    return {
      isLoaded: true,
      isSignedIn: true,
      user: ossContextUser ?? OSS_LOCAL_USER,
    };
  }
  return clerkReact.useUser() as UseAppUserReturn;
}
