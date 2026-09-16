import { expectTypeOf, test } from 'vitest';
import type {
  CodingHarnessDailyUsage,
  CodingHarnessModelUsage,
  CodingHarnessRepositoryUsage,
  CodingHarnessUsageAccuracy,
  CodingHarnessUsageByHarness,
  CodingHarnessUsageCost,
  CodingHarnessUsageReport,
  CodingHarnessUsageSource,
  CodingHarnessUsageSummary,
} from '../contracts.js';
import type { IntegrationCoverage } from '../../../../entities/agent-session/model/contracts.js';
import { getCodingHarnessUsageReport } from '../../api.js';

test('typed Usage API remains aligned with final feature contracts', () => {
  expectTypeOf<Awaited<ReturnType<typeof getCodingHarnessUsageReport>>>().toEqualTypeOf<CodingHarnessUsageReport>();
  expectTypeOf<CodingHarnessUsageReport['summary']>().toEqualTypeOf<CodingHarnessUsageSummary>();
  expectTypeOf<CodingHarnessUsageSummary['cost']>().toEqualTypeOf<CodingHarnessUsageCost>();
  expectTypeOf<CodingHarnessUsageCost['accuracy']>().toEqualTypeOf<CodingHarnessUsageAccuracy>();
  expectTypeOf<CodingHarnessUsageReport['repositories'][number]>().toEqualTypeOf<CodingHarnessRepositoryUsage>();
  expectTypeOf<CodingHarnessRepositoryUsage['byHarness'][number]>().toEqualTypeOf<CodingHarnessUsageByHarness>();
  expectTypeOf<CodingHarnessUsageByHarness['daily'][number]>().toEqualTypeOf<CodingHarnessDailyUsage>();
  expectTypeOf<CodingHarnessUsageReport['models'][number]>().toEqualTypeOf<CodingHarnessModelUsage>();
  expectTypeOf<CodingHarnessUsageReport['sources'][number]>().toEqualTypeOf<CodingHarnessUsageSource>();
  expectTypeOf<CodingHarnessUsageReport['coverage']>().toEqualTypeOf<IntegrationCoverage[]>();
});
