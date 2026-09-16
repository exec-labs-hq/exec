import { useCallback, useEffect, useMemo, useState } from 'react';

import { getCodingHarnessUsageReport } from '../api.js';
import type { CodingHarnessUsageReport } from '../model/contracts.js';
import {
  emptyUsageOverview,
  usageLookbackDays,
  usageOverviewFromReport,
} from '../model/report.js';
import type { UsageMetric, UsagePeriod, UsageScope } from '../model/view.js';

const ALL_PROJECT_USAGE_SCOPE: UsageScope = { kind: 'all-projects' };

export interface UseUsageReportOptions {
  isSettingsUsageRoute: boolean;
}

/** Owns usage scope, report freshness, and the bounded native-report refresh lifecycle. */
export function useUsageReport({ isSettingsUsageRoute }: UseUsageReportOptions) {
  const [period, setPeriod] = useState<UsagePeriod>('today');
  const [metric, setMetric] = useState<UsageMetric>('tokens');
  const [scope, setScope] = useState<UsageScope | null>(null);
  const [report, setReport] = useState<CodingHarnessUsageReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [refreshToken, setRefreshToken] = useState(0);
  const requested = scope !== null || isSettingsUsageRoute;
  const lookbackDays = usageLookbackDays(period);

  useEffect(() => {
    if (!requested) return;
    let current = true;
    setLoading(true);
    setError(null);
    void getCodingHarnessUsageReport(null, lookbackDays)
      .then((nextReport) => {
        if (!current) return;
        setReport(nextReport);
        setError(null);
      })
      .catch(() => {
        // A failed initial read is unavailable, never an empty report.
        if (current) setError("Couldn't refresh usage. Try again.");
      })
      .finally(() => {
        if (current) setLoading(false);
      });
    return () => { current = false; };
  }, [lookbackDays, refreshToken, requested]);

  const reportForPeriod = report?.lookbackDays === lookbackDays ? report : null;
  const awaitingCurrentPeriod = requested && reportForPeriod === null;
  const hasData = reportForPeriod !== null;
  const overview = useMemo(() => {
    const nextOverview = reportForPeriod
      ? usageOverviewFromReport(reportForPeriod, period, ALL_PROJECT_USAGE_SCOPE)
      : emptyUsageOverview(period);
    if (awaitingCurrentPeriod) return { ...nextOverview, updatedLabel: 'Loading local usage…' };
    return loading ? { ...nextOverview, updatedLabel: 'Refreshing local usage…' } : nextOverview;
  }, [awaitingCurrentPeriod, loading, period, reportForPeriod]);
  const modalOverview = useMemo(
    () => scope && reportForPeriod
      ? usageOverviewFromReport(reportForPeriod, period, scope)
      : emptyUsageOverview(period),
    [period, reportForPeriod, scope],
  );
  const refresh = useCallback(() => {
    setRefreshToken((value) => value + 1);
  }, []);
  const openUsage = useCallback((nextScope: UsageScope) => {
    setScope(nextScope);
    refresh();
  }, [refresh]);
  const openAllProjects = useCallback(() => {
    openUsage(ALL_PROJECT_USAGE_SCOPE);
  }, [openUsage]);
  const openProject = useCallback((projectId: string) => {
    const project = reportForPeriod?.repositories.find((repository) => repository.repositoryId === projectId);
    if (!project) return;
    openUsage({ kind: 'project', projectId, projectName: project.repositoryName });
  }, [openUsage, reportForPeriod]);
  const closeUsage = useCallback(() => {
    setScope(null);
  }, []);

  return {
    period,
    setPeriod,
    metric,
    setMetric,
    scope,
    closeUsage,
    openAllProjects,
    openProject,
    overview,
    modalOverview,
    awaitingCurrentPeriod,
    loading,
    error,
    hasData,
    refresh,
  };
}
