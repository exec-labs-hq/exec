import { expectTypeOf, test } from 'vitest';
import type { RepositorySharingStatus } from '../sharing.js';
import { getRepositorySharingStatuses } from '../../../../platform/tauri/privacy.js';

test('typed privacy client preserves the repository sharing DTO', () => {
  expectTypeOf<Awaited<ReturnType<typeof getRepositorySharingStatuses>>[number]>().toEqualTypeOf<RepositorySharingStatus>();
});
