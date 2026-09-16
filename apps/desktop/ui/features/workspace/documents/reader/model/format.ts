import {
  Database,
  File,
  FileArchive,
  FileText,
  Image as ImageGlyph,
  Presentation,
  Sheet,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';

import type { DocumentFormat } from '../../../../../entities/workspace/model/documents.js';
import type { DocumentNoticeReason } from '../../model/messages.js';

/** The size past which a text file stops being editable in the code editor. */
export const EDITOR_TEXT_LIMIT_BYTES = 100 * 1024 * 1024;

/** The glyph for a document family. */
export function glyphFor(format: DocumentFormat): LucideIcon {
  switch (format.kind) {
    case 'pdf':
    case 'word':
    case 'legacyWord':
    case 'openDocument':
    case 'pages': return FileText;
    case 'powerpoint':
    case 'legacyPowerpoint':
    case 'keynote': return Presentation;
    case 'excel':
    case 'legacyExcel':
    case 'numbers': return Sheet;
    case 'accessDatabase': return Database;
    case 'archive': return FileArchive;
    case 'png':
    case 'jpeg':
    case 'gif':
    case 'webp':
    case 'bmp':
    case 'svg':
    case 'ico':
    case 'avif':
    case 'heic':
    case 'tiff': return ImageGlyph;
    default: return File;
  }
}

/** An extension is enough to name a file that could not be opened at all. */
export function formatFromPath(path: string): DocumentFormat {
  const extension = path.includes('.') ? (path.split('.').pop() ?? '') : '';
  return { kind: 'unknown', extension };
}

/** Turns an open failure into the sentence the person should see. */
export function noticeReasonFor(error: unknown): DocumentNoticeReason {
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code)
      : '';
  if (code === 'too_large') return 'tooLarge';
  if (code === 'not_a_file') return 'unsupportedFormat';
  return 'fileMissing';
}
