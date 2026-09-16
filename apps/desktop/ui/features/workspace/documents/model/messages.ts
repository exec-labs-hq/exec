/**
 * Every sentence the workspace document viewers can show a person.
 *
 * Copy stays separate from the view components so it can be reviewed and
 * tested independently of rendering.
 */
import type { DocumentFormat } from '../../../../entities/workspace/model/documents.js';

export type DocumentNoticeReason =
  | 'unsupportedFormat'
  | 'tooLarge'
  | 'passwordProtected'
  | 'corrupt'
  | 'fileMissing'
  | 'fileChanged'
  | 'loadFailed';

export type DocumentMessageAction = 'openExternally' | 'tryAgain' | 'cancel' | 'none';

export interface DocumentMessageCopy {
  title: string;
  /** Omitted when the title and the action already say everything. */
  body?: string;
  action: DocumentMessageAction;
}

/**
 * How a native-classified document format is named in product copy.
 *
 * Sentence case keeps it legible inside a longer sentence. An unknown format
 * falls back to its extension instead of a guess.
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
    // Neither format is previewed. Naming it still explains what the file is.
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

/** The most common unsupported-format title makes the current limitation clear. */
function unsupportedTitle(format: DocumentFormat): string {
  const name = formatName(format);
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
 * Whole numbers make the size limit a rule someone can remember.
 */
export function sizeLabel(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  return mb >= 1024 ? `${Math.round(mb / 1024)} GB` : `${Math.round(mb)} MB`;
}

export const LOADING_COPY: DocumentMessageCopy = {
  title: 'Opening document',
  action: 'none',
};
