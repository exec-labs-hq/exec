/**
 * Every sentence this feature can show a person, in one file.
 *
 * Copy lives apart from the components that render it for two reasons. It is
 * reviewable as writing rather than buried in markup, and it is testable: a test
 * can assert that no message names a file extension or uses a word from the
 * forbidden-terms list without rendering anything.
 *
 * The house style, from `.agent/error-ux.md`:
 *   - The title carries the specific reason. It is the one line everyone reads,
 *     so spending it on a generic phrase wastes it.
 *   - Name the format the way a person would say it. "Word document", never
 *     "DOCX" and never "application/vnd.openxmlformats...".
 *   - Never blame the person, and never expose internal vocabulary.
 *   - At most one action. A second one is a decision they did not ask to make.
 */
import type { DocumentFormat } from '../../../shared/ipc.js';

/** What went wrong, in the vocabulary the viewer reasons about. */
export type DocumentNoticeReason =
  | 'unsupportedFormat'
  | 'tooLarge'
  | 'passwordProtected'
  | 'corrupt'
  | 'fileMissing'
  | 'fileChanged'
  | 'loadFailed';

/** What a message offers the person, if anything. */
export type DocumentMessageAction = 'openExternally' | 'tryAgain' | 'cancel' | 'none';

export interface DocumentMessageCopy {
  title: string;
  /** Omitted when the title and the action already say everything. */
  body?: string;
  action: DocumentMessageAction;
}

/**
 * How a format is named in a sentence.
 *
 * Sentence case, because these appear mid-title. An unrecognised format falls
 * back to its extension rather than to a guess, which is honest and still
 * specific enough to be useful.
 */
export function formatName(format: DocumentFormat): string {
  switch (format.kind) {
    case 'pdf': return 'PDF';
    case 'png':
    case 'jpeg':
    case 'gif':
    case 'webp':
    case 'bmp':
    case 'ico':
    case 'avif': return 'Image';
    case 'svg': return 'SVG image';
    // Named so the message can say what the file is, even though neither is
    // previewed. "HEIC photo previews aren't supported yet" tells someone
    // something; ".heic files aren't supported yet" tells them less.
    case 'heic': return 'HEIC photo';
    case 'tiff': return 'TIFF image';
    case 'word':
    case 'legacyWord': return 'Word document';
    case 'powerpoint':
    case 'legacyPowerpoint': return 'PowerPoint presentation';
    case 'excel':
    case 'legacyExcel': return 'Excel spreadsheet';
    case 'openDocument': return 'OpenDocument file';
    case 'accessDatabase': return 'Access database';
    case 'keynote': return 'Keynote presentation';
    case 'numbers': return 'Numbers spreadsheet';
    case 'pages': return 'Pages document';
    case 'archive': return 'Archive';
    default: {
      const extension = format.extension?.replace(/^\./, '').trim();
      return extension ? `.${extension}` : 'This kind of';
    }
  }
}

/**
 * The `unsupportedFormat` title, which is the one people see most.
 *
 * "aren't supported yet" is deliberate. It is honest about the present without
 * promising a date, and it tells the person the file is fine and the
 * application is the limitation, which is the truth.
 */
function unsupportedTitle(format: DocumentFormat): string {
  const name = formatName(format);
  // A named format takes the possessive-free plural: "Word document previews".
  // An extension does not - ".xyz file previews" reads like a typo - so it takes
  // the plural of the extension itself, and a file with no extension at all
  // takes a phrase that still forms a sentence.
  if (format.kind !== 'unknown') return `${name} previews aren't supported yet`;
  return name === 'This kind of'
    ? "This kind of file can't be previewed yet"
    : `${name} files aren't supported yet`;
}

export function noticeCopy(
  reason: DocumentNoticeReason,
  format: DocumentFormat,
  sizeLimitLabel: string,
): DocumentMessageCopy {
  switch (reason) {
    case 'unsupportedFormat':
      return {
        title: unsupportedTitle(format),
        body: 'Open this file in another app to view it',
        action: 'openExternally',
      };
    case 'tooLarge':
      return {
        title: 'This file is too large to preview',
        body: `Files over ${sizeLimitLabel} need another app`,
        action: 'openExternally',
      };
    case 'passwordProtected':
      return {
        title: 'This file is password protected',
        body: 'Open it in another app to unlock it',
        action: 'openExternally',
      };
    case 'corrupt':
      return {
        title: "This file couldn't be read",
        body: 'It may be incomplete or damaged',
        action: 'openExternally',
      };
    case 'fileMissing':
      return {
        title: 'This file is no longer here',
        body: 'It may have been moved or deleted',
        action: 'tryAgain',
      };
    case 'fileChanged':
      return {
        title: 'This file changed while it was open',
        body: 'Reload it to see the latest version',
        action: 'tryAgain',
      };
    case 'loadFailed':
      return { title: "This file couldn't be opened", action: 'tryAgain' };
  }
}

/**
 * A byte count as a person would say it.
 *
 * Whole numbers only. "Files over 50 MB" is a rule someone can hold in their
 * head; "files over 47.68 MB" reads like a bug.
 */
export function sizeLabel(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  return mb >= 1024 ? `${Math.round(mb / 1024)} GB` : `${Math.round(mb)} MB`;
}

/** The one loading sentence, so every surface that shows it says the same thing. */
export const LOADING_COPY: DocumentMessageCopy = {
  title: 'Opening document',
  action: 'none',
};
