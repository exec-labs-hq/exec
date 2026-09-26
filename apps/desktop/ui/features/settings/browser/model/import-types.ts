/**
 * The import contract with the native side (see src/browser/import/mod.rs).
 *
 * These shapes mirror the Rust serde structs exactly, in camelCase. Cookies,
 * saved passwords, and history can each be chosen on their own.
 */

/** One importable profile within a browser. */
export interface ImportProfile {
  id: string;
  name: string;
  email: string | null;
  /** A `data:` URL of the account picture, when the browser has one. */
  picture: string | null;
  path: string;
  cookieCount: number;
}

/** One browser Exec can import from, available or not with a plain reason. */
export interface ImportBrowser {
  id: string;
  name: string;
  available: boolean;
  reason: string | null;
  profiles: ImportProfile[];
}

/** What the person asked to import. */
export interface ImportRequest {
  profilePath: string;
  cookies: boolean;
  passwords: boolean;
  history: boolean;
}

/** What actually landed, so the dialog can confirm honestly. */
export interface ImportResult {
  cookiesImported: number;
  passwordsImported: number;
  historyImported: number;
}

/** A data kind the person can choose to import. */
export type ImportKindId = 'cookies' | 'passwords' | 'history';

export interface ImportDataKind {
  id: ImportKindId;
  label: string;
  description: string;
}

/** The kinds the picker offers, in order. */
export const IMPORT_DATA_KINDS: readonly ImportDataKind[] = [
  {
    id: 'cookies',
    label: 'Cookies',
    description: 'Signs the built-in browser into the sites you are already using. Google keeps its sign-in with each browser, so sign in to Google here once.',
  },
  {
    id: 'passwords',
    label: 'Saved passwords',
    description: 'Stored in your macOS Keychain. Passwords you saved in Exec are kept.',
  },
  {
    id: 'history',
    label: 'Browsing history',
    description: 'The last 90 days, for search and address bar suggestions.',
  },
] as const;

/** Which kinds are switched on in the dialog. */
export type ImportSelection = Record<ImportKindId, boolean>;

export const DEFAULT_IMPORT_SELECTION: ImportSelection = { cookies: true, passwords: true, history: true };
