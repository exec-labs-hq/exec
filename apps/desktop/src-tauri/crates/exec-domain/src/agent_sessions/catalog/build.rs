use super::super::index::{IndexEntry, ProviderOutcome, ProviderReport};
use super::super::integrations::{canonical_id, integration_id_for_harness};
use super::super::providers::adapters;
use super::super::repository_match::fingerprint;
use super::super::types::{
    AgentExperience, AgentSessionReason, CatalogRow, ResumeAvailability, RowOrigin,
};
use super::finalize::finish;
use super::pagination::mint_token;
use super::provider::provider_key;
use super::service::AgentSessionCatalog;
use super::types::{RefreshContext, Snapshot, ThreadRef};
use super::worktrees::{
    directory_identity, label_for_cwd, resume_availability, thread_for, working_copy_label,
};
use std::collections::{HashMap, HashSet};
use std::sync::atomic::Ordering;

impl AgentSessionCatalog {
    pub fn build(&self, context: RefreshContext, reports: &[ProviderReport]) -> Snapshot {
        let generation = self.generation.fetch_add(1, Ordering::SeqCst);
        let stale_providers: HashSet<&str> = reports
            .iter()
            .filter(|report| matches!(report.outcome, ProviderOutcome::Failed(_)))
            .map(|report| canonical_id(report.provider_id))
            .collect();

        // Worktree identity is resolved once here, not once per row.
        let threads: Vec<(ThreadRef, Option<(u64, u64)>)> = context
            .threads
            .iter()
            .map(|thread| {
                let identity =
                    fingerprint(&thread.worktree_path).map(|print| (print.device, print.inode));
                (thread.clone(), identity)
            })
            .collect();
        let active_worktree = context
            .active_thread_id
            .as_deref()
            .and_then(|active| {
                threads
                    .iter()
                    .find(|(thread, _)| thread.thread_id == active)
            })
            .and_then(|(_, identity)| *identity);

        let enabled_ids: HashSet<&str> = context
            .enabled_integrations
            .iter()
            .map(|integration| integration.id.as_str())
            .collect();
        let mut provider_entries: HashMap<(String, String), IndexEntry> = HashMap::new();
        let indexed_rows = if context.key.repository_id == "all" {
            self.index.rows_all()
        } else {
            self.index.rows_for(context.identity)
        };
        for entry in indexed_rows {
            if !enabled_ids.contains(canonical_id(entry.provider_id)) {
                continue;
            }
            provider_entries.insert(
                (
                    canonical_id(entry.provider_id).to_string(),
                    entry.resume_locator.clone(),
                ),
                entry,
            );
        }

        let mut rows: Vec<CatalogRow> = Vec::new();
        let mut seen_exec_bindings: HashSet<(String, String)> = HashSet::new();

        // 1. Exec's own conversations. These are listed whatever the providers
        //    did, and they consume any provider session they own. The store
        //    supplies them newest first. Older builds could have created more
        //    than one conversation for the same provider resume locator, so
        //    retain the same newest-wins policy the store uses when reopening
        //    one. The older durable rows stay untouched; they are simply not
        //    presented as separate copies of one agent session.
        for conversation in &context.conversations {
            let integration_id = integration_id_for_harness(&conversation.harness_id);
            if !enabled_ids.contains(integration_id) {
                continue;
            }
            let provider_id = provider_key(integration_id);
            if let Some(native_session_id) = &conversation.native_session_id {
                let binding = (integration_id.to_string(), native_session_id.clone());
                if !seen_exec_bindings.insert(binding) {
                    continue;
                }
            }
            let matched = conversation.native_session_id.as_ref().and_then(|native| {
                provider_entries.remove(&(integration_id.to_string(), native.clone()))
            });
            let recorded_cwd = matched.as_ref().map(|entry| entry.recorded_cwd.clone());
            let updated_at = matched
                .as_ref()
                .map(|entry| entry.updated_at.max(conversation.updated_at))
                .unwrap_or(conversation.updated_at);
            let (mut resume, mut resume_reason) = match conversation.native_session_id.as_ref() {
                Some(_) => adapters()
                    .iter()
                    .find(|adapter| adapter.provider_id() == provider_id)
                    .map(|adapter| resume_availability(*adapter, &context))
                    .unwrap_or((
                        ResumeAvailability::Unavailable,
                        Some(AgentSessionReason::ResumeUnsupported),
                    )),
                None => (
                    ResumeAvailability::Unavailable,
                    Some(AgentSessionReason::ResumeUnsupported),
                ),
            };
            if let Some(cwd) = &recorded_cwd {
                if !cwd.is_dir() {
                    resume = ResumeAvailability::Unavailable;
                    resume_reason = Some(AgentSessionReason::WorkingCopyUnavailable);
                }
            }
            rows.push(CatalogRow {
                token: mint_token(),
                origin: RowOrigin::Exec,
                integration_id: integration_id.to_string(),
                provider_id,
                experience: adapters()
                    .iter()
                    .find(|adapter| adapter.provider_id() == provider_id)
                    .map(|adapter| adapter.experience())
                    .unwrap_or(AgentExperience::Managed),
                native_session_id: conversation.native_session_id.clone(),
                conversation_id: Some(conversation.conversation_id.clone()),
                thread_id: Some(conversation.thread_id.clone()),
                // OpenCode has no per-session source file; see the provider
                // branch below for why this must stay None.
                source_path: matched.as_ref().and_then(|entry| {
                    (entry.provider_id != super::super::providers::opencode::OPENCODE_PROVIDER_ID
                        && entry.provider_id
                            != super::super::providers::antigravity::ANTIGRAVITY_PROVIDER_ID)
                        .then(|| entry.path.clone())
                }),
                recorded_cwd: recorded_cwd.clone(),
                source_fingerprint: matched.as_ref().and_then(|entry| {
                    (entry.provider_id != super::super::providers::opencode::OPENCODE_PROVIDER_ID
                        && entry.provider_id
                            != super::super::providers::antigravity::ANTIGRAVITY_PROVIDER_ID)
                        .then_some(entry.fingerprint)
                }),
                title: conversation.title.clone(),
                updated_at,
                resume,
                resume_reason,
                working_copy_label: working_copy_label(
                    recorded_cwd.as_deref(),
                    &threads,
                    conversation.thread_id.as_str(),
                    active_worktree,
                ),
                // Exec-owned conversation metadata remains current when a
                // provider source fails. Only a joined provider fact is stale.
                stale: matched
                    .as_ref()
                    .is_some_and(|entry| stale_providers.contains(canonical_id(entry.provider_id))),
            });
        }

        // 2. Provider sessions Exec has never opened.
        for entry in provider_entries.into_values() {
            let Some(adapter) = super::super::providers::adapter(entry.provider_id) else {
                continue;
            };
            let owning_thread = thread_for(&entry.recorded_cwd, &threads);
            let (mut resume, mut resume_reason) = resume_availability(adapter, &context);
            let has_safe_destination = if context.key.repository_id == "all" {
                owning_thread.is_some()
            } else {
                !context.threads.is_empty()
            };
            if !entry.recorded_cwd.is_dir() {
                resume = ResumeAvailability::Unavailable;
                resume_reason = Some(AgentSessionReason::WorkingCopyUnavailable);
            } else if !has_safe_destination {
                resume = ResumeAvailability::Unavailable;
                resume_reason = Some(AgentSessionReason::RepositoryUnavailable);
            }
            let title = entry
                .title
                .as_deref()
                .and_then(super::super::types::sanitize_display_text)
                .unwrap_or_else(|| {
                    super::super::types::fallback_title(
                        adapter.display_name(),
                        &entry.provider_session_id,
                    )
                });
            rows.push(CatalogRow {
                token: mint_token(),
                origin: RowOrigin::Provider,
                integration_id: canonical_id(adapter.provider_id()).to_string(),
                provider_id: adapter.provider_id(),
                experience: adapter.experience(),
                native_session_id: Some(entry.resume_locator.clone()),
                conversation_id: None,
                thread_id: owning_thread.map(|thread| thread.thread_id.clone()),
                // OpenCode and Antigravity sessions share live databases, not one file per
                // session: there is no single source file to revalidate, and
                // the database fingerprint moves on every write.
                source_path: if entry.provider_id
                    == super::super::providers::opencode::OPENCODE_PROVIDER_ID
                    || entry.provider_id
                        == super::super::providers::antigravity::ANTIGRAVITY_PROVIDER_ID
                {
                    None
                } else {
                    Some(entry.path.clone())
                },
                recorded_cwd: Some(entry.recorded_cwd.clone()),
                source_fingerprint: if entry.provider_id
                    == super::super::providers::opencode::OPENCODE_PROVIDER_ID
                    || entry.provider_id
                        == super::super::providers::antigravity::ANTIGRAVITY_PROVIDER_ID
                {
                    None
                } else {
                    Some(entry.fingerprint)
                },
                title,
                updated_at: entry.updated_at,
                resume,
                resume_reason,
                working_copy_label: if context.key.repository_id == "all" {
                    label_for_cwd(&entry.recorded_cwd, None, None)
                } else {
                    label_for_cwd(
                        &entry.recorded_cwd,
                        directory_identity(&entry.recorded_cwd),
                        active_worktree,
                    )
                },
                stale: stale_providers.contains(canonical_id(entry.provider_id)),
            });
        }

        finish(context, reports, generation, rows)
    }
}
