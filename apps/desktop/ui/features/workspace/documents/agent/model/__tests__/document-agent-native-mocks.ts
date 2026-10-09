import { vi } from 'vitest';

/**
 * Native boundaries the document agent talks to, shared by its test files.
 *
 * This module imports nothing but vitest on purpose: the `vi.mock` factories
 * that read it run while the harness is still importing the code under test.
 */
export const native = {
  createFile: vi.fn(), metadata: vi.fn(), readFile: vi.fn(), writeFile: vi.fn(),
  restoreFile: vi.fn(), createSession: vi.fn(), send: vi.fn(), close: vi.fn(),
  listen: vi.fn(), respond: vi.fn(), renameFile: vi.fn(),
};

export const contentModule = () => ({
  createMarkdownWorkspaceFile: native.createFile, getFileMetadata: native.metadata,
  readWorkspaceFile: native.readFile, writeWorkspaceFile: native.writeFile,
  restoreMarkdownWorkspaceFile: native.restoreFile, renameMarkdownWorkspaceFile: native.renameFile,
});

export const documentsModule = () => ({
  createDocumentHarnessSession: native.createSession,
  sendDocumentHarnessText: native.send, closeDocumentHarnessSession: native.close,
  respondDocumentHarnessRequest: native.respond,
});

export const eventsModule = () => ({ onHarnessEvent: native.listen });
