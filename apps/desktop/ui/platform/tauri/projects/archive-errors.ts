/** Reviewed restore recovery copy. Raw Git output never reaches Settings. */
const RESTORE_ERRORS: Readonly<Record<string, string>> = {
  snapshot_unavailable:
    'The saved files are unavailable. The archive and chat history have been kept.',
  archive_snapshot_changed: 'The saved snapshot has changed. The archive has been kept.',
  archive_branch_changed:
    'The branch has changed since archiving. Keep its changes safe before restoring.',
  archive_branch_in_use:
    'This branch is open in another work tree. Close that work tree before restoring.',
  archive_folder_exists:
    'The original folder already exists. Move it before unarchiving this work tree.',
  archive_conflict:
    'The original folder could not be safely restored. Its files and archive have been kept.',
  not_found: 'This archive is no longer available. Refresh the list.',
};

export class ArchiveRestoreError extends Error {
  constructor(code: string | undefined) {
    super(
      RESTORE_ERRORS[code ?? ''] ??
        'Could not unarchive this item. Its archive has been kept. Try again.',
    );
    this.name = 'ArchiveRestoreError';
  }
}

export function archiveRestoreErrorCopy(error: unknown): string {
  return error instanceof ArchiveRestoreError
    ? error.message
    : 'Could not unarchive this item. Its archive has been kept. Try again.';
}
