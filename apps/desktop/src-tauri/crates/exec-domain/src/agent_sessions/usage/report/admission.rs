//! Provider-scan admission into the aggregate usage projection.

use super::*;

impl ReportAccumulator {
    pub(in crate::agent_sessions::usage) fn add_scan(
        &mut self,
        spec: HarnessSpec,
        scan: ProviderScan,
        user_id: &str,
    ) -> ScanAcceptance {
        let ProviderScan {
            status,
            records_read,
            files,
        } = scan;
        // A finite scan is deliberately conservative. If it was capped or one
        // source item could not be read, a numeric subtotal must not look like
        // a complete cost for the repository or its parent aggregate.
        let cost_incomplete = matches!(
            status,
            UsageSourceStatus::Partial | UsageSourceStatus::Limited
        );
        let mut acceptance = ScanAcceptance {
            status,
            records_examined: records_read,
            ..ScanAcceptance::default()
        };
        let mut sessions = HashSet::new();
        for mut file in files {
            acceptance.has_out_of_window_history |= file.has_out_of_window_history;
            if cost_incomplete {
                file.mark_cost_incomplete();
            }
            // A transcript names one source session. If it supplies a
            // malformed or conflicting working directory, none of its numeric
            // events can be assigned to a project safely. Dropping the whole
            // session is deliberately stricter than keeping the early events:
            // a later conflict proves the file does not have one stable
            // project binding.
            if file.project_binding_invalid {
                acceptance.unattributed_sessions =
                    acceptance.unattributed_sessions.saturating_add(1);
                acceptance.unattributed_records = acceptance
                    .unattributed_records
                    .saturating_add(file.observed_events());
                continue;
            }
            if file.total.events == 0 {
                acceptance.unattributed_records = acceptance
                    .unattributed_records
                    .saturating_add(file.unattributed_events);
                continue;
            }

            // A source record is admitted only when its recorded working
            // directory resolves to one of the opaque repository targets this
            // command already authorized. Never synthesize an id from a local
            // path and never pool unknown work under an invented project.
            let repository_index = file
                .recorded_cwd
                .as_deref()
                .and_then(repository_match::resolve_identity)
                .and_then(|identity| self.target_index_for_identity(identity, user_id));
            let Some(repository_index) = repository_index else {
                acceptance.unmatched_sessions = acceptance.unmatched_sessions.saturating_add(1);
                acceptance.unmatched_records = acceptance
                    .unmatched_records
                    .saturating_add(file.observed_events());
                continue;
            };
            if !file.session_count_unknown {
                acceptance.admitted_sessions = acceptance.admitted_sessions.saturating_add(1);
            } else {
                acceptance.unattributed_sessions =
                    acceptance.unattributed_sessions.saturating_add(1);
            }
            acceptance.admitted_records = acceptance
                .admitted_records
                .saturating_add(file.total.events);
            acceptance.unattributed_records = acceptance
                .unattributed_records
                .saturating_add(file.unattributed_events);

            let repository = &mut self.repositories[repository_index];
            repository.total.merge(&file.total);
            for (day, total) in &file.daily {
                repository
                    .daily
                    .entry(day.clone())
                    .or_default()
                    .merge(total);
            }
            let harness = repository
                .harnesses
                .entry(spec.id.clone())
                .or_insert_with(|| HarnessAccumulator::new(spec.clone()));
            if !file.session_count_unknown {
                harness.sessions.insert(file.source_key);
            }
            harness.total.merge(&file.total);
            for (day, total) in file.daily {
                harness.daily.entry(day).or_default().merge(&total);
            }

            for (model_name, acc) in file.models {
                let model_entry =
                    self.models
                        .entry(model_name.clone())
                        .or_insert_with(|| ModelAccumulator {
                            display_name: format_model_display_name(&model_name),
                            harnesses: HashSet::new(),
                            sessions: HashSet::new(),
                            total: UsageAccumulator::default(),
                        });
                model_entry.harnesses.insert(spec.display_name.clone());
                if !file.session_count_unknown {
                    model_entry
                        .sessions
                        .insert((spec.id.clone(), file.source_key));
                }
                model_entry.total.merge(&acc);
            }

            if !file.session_count_unknown {
                sessions.insert(file.source_key);
            }
        }
        self.sources.push(HarnessUsageSource {
            harness_id: spec.id,
            display_name: spec.display_name,
            status,
            records_read,
            sessions_with_usage: sessions.len() as u64,
        });
        acceptance
    }
}
