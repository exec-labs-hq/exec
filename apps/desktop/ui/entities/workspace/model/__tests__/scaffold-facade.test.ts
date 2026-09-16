import { expectTypeOf, test } from 'vitest';
import type { ScaffoldRequirements, ScaffoldTemplate } from '../scaffold.js';
import { checkScaffoldRequirements, startScaffold } from '../../../../platform/tauri/projects/starts.js';

test('typed project clients preserve scaffold DTO identities', () => {
  expectTypeOf<Parameters<typeof checkScaffoldRequirements>[0]>().toEqualTypeOf<ScaffoldTemplate>();
  expectTypeOf<Parameters<typeof startScaffold>[2]>().toEqualTypeOf<ScaffoldTemplate>();
  expectTypeOf<Awaited<ReturnType<typeof checkScaffoldRequirements>>>().toEqualTypeOf<ScaffoldRequirements>();
});
