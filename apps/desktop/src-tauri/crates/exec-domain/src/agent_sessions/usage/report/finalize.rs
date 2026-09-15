//! Deterministic rendering of an accumulated usage projection.

use super::*;

impl ReportAccumulator {
    pub(in crate::agent_sessions::usage) fn finish(mut self) -> CodingHarnessUsageReport {
        self.sources.sort_by(|left, right| {
            left.display_name
                .cmp(&right.display_name)
                .then(left.harness_id.cmp(&right.harness_id))
        });
        self.coverage.sort_by(|left, right| {
            left.display_name
                .cmp(&right.display_name)
                .then(left.integration_id.cmp(&right.integration_id))
        });
        let mut overall = UsageAccumulator::default();
        let mut repositories = Vec::with_capacity(self.targets.len());
        for (target, accumulator) in self.targets.into_iter().zip(self.repositories) {
            overall.merge(&accumulator.total);
            let mut by_harness: Vec<HarnessUsage> = accumulator
                .harnesses
                .into_values()
                .map(|harness| HarnessUsage {
                    harness_id: harness.spec.id,
                    display_name: harness.spec.display_name,
                    sessions_with_usage: harness.sessions.len() as u64,
                    summary: harness.total.summary(),
                    daily: daily(harness.daily),
                })
                .collect();
            by_harness.sort_by(|left, right| left.display_name.cmp(&right.display_name));
            repositories.push(RepositoryUsage {
                repository_id: target.repository_id,
                repository_name: target.repository_name,
                summary: accumulator.total.summary(),
                by_harness,
                daily: daily(accumulator.daily),
            });
        }
        repositories.sort_by(|left, right| {
            right
                .summary
                .total_tokens
                .cmp(&left.summary.total_tokens)
                .then(left.repository_name.cmp(&right.repository_name))
        });

        let mut models: Vec<ModelUsage> = self
            .models
            .into_iter()
            .map(|(model_id, acc)| {
                let mut harnesses: Vec<String> = acc.harnesses.into_iter().collect();
                harnesses.sort();
                ModelUsage {
                    model_id,
                    display_name: acc.display_name,
                    harnesses,
                    sessions_with_usage: acc.sessions.len() as u64,
                    summary: acc.total.summary(),
                }
            })
            .collect();
        models.sort_by(|left, right| {
            right
                .summary
                .total_tokens
                .cmp(&left.summary.total_tokens)
                .then(left.display_name.cmp(&right.display_name))
        });

        CodingHarnessUsageReport {
            generated_at: self.generated_at,
            lookback_days: self.lookback_days,
            summary: overall.summary(),
            repositories,
            models,
            sources: self.sources,
            coverage: self.coverage,
        }
    }
}
