import type { FileMetadata } from '../../../../entities/workspace/model/file-metadata.js';
import { createMarkdownWorkspaceFile } from '../../../../platform/tauri/files/content.js';
import { isServiceError } from '../../../../platform/tauri/client.js';
import { markdownTitleCandidate } from '../model/markdown-name.js';

/** Native code for a filename that already belongs to another file. */
export const NAME_TAKEN_CODE = 'name_taken';

/** Upper bound on names tried, so a crowded folder fails instead of looping. */
export const MAX_NAME_ATTEMPTS = 100;

export const isNameTaken = (error: unknown): boolean =>
  isServiceError(error) && error.code === NAME_TAKEN_CODE;

/**
 * Create a Markdown file, moving to the next free name when one is taken.
 *
 * Native creates exclusively and never overwrites, so each attempt is safe on
 * its own and a concurrent writer can only make us try the next name. Only a
 * taken name is retried: any other failure is the real answer.
 */
export async function createMarkdownWithFreeName(
  threadId: string,
  title: string,
  content: string,
): Promise<FileMetadata> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await createMarkdownWorkspaceFile(threadId, markdownTitleCandidate(title, attempt), content);
    } catch (error) {
      if (!isNameTaken(error) || attempt >= MAX_NAME_ATTEMPTS) throw error;
    }
  }
}
