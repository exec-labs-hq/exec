import { invokeFinite } from '../client.js';
import { isBrowserPreview, mockCommand } from '../runtime.js';

export const revealWorkspacePath = (path: string): Promise<void> =>
  isBrowserPreview ? mockCommand('reveal_path', { path }) : invokeFinite('reveal_path', { path });

export const openWorkspacePathExternal = (path: string): Promise<void> =>
  isBrowserPreview
    ? mockCommand('open_path_external', { path })
    : invokeFinite('open_path_external', { path });
