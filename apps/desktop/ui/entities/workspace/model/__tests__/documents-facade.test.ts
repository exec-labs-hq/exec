import { expectTypeOf, test } from 'vitest';
import type {
  DocumentFormat,
  DocumentSource,
  DocumentViewerKind,
} from '../documents.js';
import { openDocument } from '../../../../platform/tauri/documents.js';

test('typed documents client preserves document viewer DTO identities', () => {
  expectTypeOf<Awaited<ReturnType<typeof openDocument>>>().toEqualTypeOf<DocumentSource>();
  expectTypeOf<DocumentSource['viewerKind']>().toEqualTypeOf<DocumentViewerKind>();
  expectTypeOf<DocumentSource['format']>().toEqualTypeOf<DocumentFormat>();
});
