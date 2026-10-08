import { useCallback, useEffect, useMemo, useState } from 'react';

import { getCodingHarnessUsageReport } from '../api.js';
import type { CodingHarnessUsageReport } from '../model/contracts.js';
import { usagePeriodDays, type UsagePeriod } from '../model/period.js';
import { summarizeUsage, type UsageSummary } from '../model/summarize.js';

export interface UsageReportState {
  /** Null until a report for this period has been read. Never a zeroed stand-in. */
  summary: UsageSummary | null;
  refreshing: boolean;
  /** Set when the latest read failed; `summary` still holds the last good one. */
  error: string | null;
  refresh: () => void;
}

/**
 * Reads usage for one period when mounted and whenever the period or a manual
 * refresh changes. A failed read keeps the last good report and says so, and a
 * slow read for an old period can never replace the current one.
 */
export function useUsageReport(period: UsagePeriod): UsageReportState {
  const lookbackDays = usagePeriodDays(period);
  const [report, setReport] = useState<CodingHarnessUsageReport | null>(null);
  const [refreshing, setRefreshing] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshToken, setRefreshToken] = useState(0);

  useEffect(() => {
    let current = true;
    setRefreshing(true);
    setError(null);
    getCodingHarnessUsageReport(lookbackDays)
      .then((next) => { if (current) setReport(next); })
      .catch(() => { if (current) setError("Couldn't read usage. Try again."); })
      .finally(() => { if (current) setRefreshing(false); });
    return () => { current = false; };
  }, [lookbackDays, refreshToken]);

  const summary = useMemo(
    () => (report && report.lookbackDays === lookbackDays ? summarizeUsage(report) : null),
    [report, lookbackDays],
  );
  const refresh = useCallback(() => setRefreshToken((token) => token + 1), []);
  return { summary, refreshing, error, refresh };
}
