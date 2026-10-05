//! Daemon-owned seating for durable Loop Run jobs.

use std::sync::Arc;

use exec_domain::harness_host::runtime::{
    close_conversation_for_archive, create_thread_conversation_with_id, send_conversation_text,
    WorkerCapabilityRevoker,
};
use exec_domain::orchestration::launch_profile::managed_launch_profile;
use exec_domain::store::runs::ClaimedRunJob;
use exec_domain::store::Store;
use exec_domain::VerifiedPrincipal;

use crate::services::Services;

const ENGINE_ID: &str = "run-engine";
const MAX_USERS_PER_PASS: i64 = 8;
const PARENT_HARNESS_ORDER: [&str; 4] = ["codex", "claude_code", "pi", "opencode"];

#[derive(Debug, Clone, PartialEq, Eq)]
struct ParentCandidate {
    harness_id: String,
}

trait ParentSessionHost {
    fn candidates(&self, user_id: &str) -> Result<Vec<ParentCandidate>, String>;
    fn create_parent(
        &self,
        user_id: &str,
        thread_id: &str,
        title: &str,
        candidate: &ParentCandidate,
    ) -> Result<String, String>;
    fn send_objective(
        &self,
        user_id: &str,
        conversation_id: &str,
        objective: &str,
    ) -> Result<(), String>;
    fn close_parent(&self, user_id: &str, conversation_id: &str) -> Result<(), String>;
}

struct DaemonParentSessionHost<'a> {
    services: &'a Services,
}

impl ParentSessionHost for DaemonParentSessionHost<'_> {
    fn candidates(&self, user_id: &str) -> Result<Vec<ParentCandidate>, String> {
        let enabled = self.services.store.enabled_harness_ids(user_id)?;
        Ok(PARENT_HARNESS_ORDER
            .iter()
            .filter(|id| enabled.contains(**id) && managed_launch_profile(id).is_some())
            .map(|id| ParentCandidate {
                harness_id: (*id).to_string(),
            })
            .collect())
    }

    fn create_parent(
        &self,
        user_id: &str,
        thread_id: &str,
        title: &str,
        candidate: &ParentCandidate,
    ) -> Result<String, String> {
        let conversation_id = uuid::Uuid::new_v4().to_string();
        let delegation = self
            .services
            .delegations
            .issue_root(
                VerifiedPrincipal {
                    user_id: user_id.to_string(),
                    organization_id: None,
                    organization_role: None,
                },
                thread_id.to_string(),
                conversation_id.clone(),
            )
            .map_err(|error| error.code)?;
        match self
            .services
            .runtime
            .block_on(create_thread_conversation_with_id(
                self.services.harness.clone(),
                self.services.tasks.clone(),
                user_id.to_string(),
                thread_id.to_string(),
                candidate.harness_id.clone(),
                None,
                title.to_string(),
                conversation_id.clone(),
                Some(delegation),
                None,
            )) {
            Ok(ready) => Ok(ready.binding.session_id),
            Err(error) => {
                self.services
                    .delegations
                    .revoke_conversation(&conversation_id);
                Err(error.code)
            }
        }
    }

    fn send_objective(
        &self,
        user_id: &str,
        conversation_id: &str,
        objective: &str,
    ) -> Result<(), String> {
        self.services
            .runtime
            .block_on(send_conversation_text(
                self.services.harness.clone(),
                self.services.tasks.clone(),
                user_id.to_string(),
                conversation_id.to_string(),
                objective.to_string(),
                None,
            ))
            .map_err(|error| error.code)
    }

    fn close_parent(&self, user_id: &str, conversation_id: &str) -> Result<(), String> {
        let result = self
            .services
            .runtime
            .block_on(close_conversation_for_archive(
                self.services.harness.clone(),
                user_id.to_string(),
                conversation_id.to_string(),
            ))
            .map(|_| ())
            .map_err(|error| error.code);
        self.services
            .delegations
            .revoke_conversation(conversation_id);
        result
    }
}

/// Claim and seat one Run for each owner with durable setup work.
///
/// This loop deliberately has no cloud or active-organization dependency.
/// The Run's owner, repository thread, and objective were persisted at
/// admission, while the parent receives an org-less root capability and picks
/// its own worker roles through ordinary delegation.
pub(crate) fn pump_scheduled_run_jobs(services: &Services) {
    let users = match services
        .store
        .run_job_users_needing_service(MAX_USERS_PER_PASS)
    {
        Ok(users) => users,
        Err(_) => return,
    };
    let host = DaemonParentSessionHost { services };
    for user_id in users {
        let now_ms = services.now_ms();
        if services.store.reconcile_run_jobs(&user_id, now_ms).is_err() {
            continue;
        }
        let claimed = match services.store.claim_run_job(&user_id, ENGINE_ID, now_ms) {
            Ok(claimed) => claimed,
            Err(_) => continue,
        };
        if let Some(claimed) = claimed {
            let _ = seat_claimed_run(&host, services.store.clone(), claimed, now_ms);
        }
    }
}

fn seat_claimed_run<H: ParentSessionHost>(
    host: &H,
    store: Arc<Store>,
    claimed: ClaimedRunJob,
    now_ms: i64,
) -> Result<(), String> {
    let user_id = &claimed.run.user_id;
    if store
        .materialize_run_artifacts(user_id, &claimed.run.id)
        .is_err()
    {
        fail_claim(&store, &claimed, "run_materialization_failed", now_ms)?;
        return Ok(());
    }
    let (Some(loop_id), Some(thread_id)) = (&claimed.run.loop_id, &claimed.run.thread_id) else {
        fail_claim(&store, &claimed, "loop_unavailable", now_ms)?;
        return Ok(());
    };
    let title = match store.loop_by_id(user_id, loop_id)? {
        Some(loop_record) => loop_record.name,
        None => {
            fail_claim(&store, &claimed, "loop_unavailable", now_ms)?;
            return Ok(());
        }
    };
    let candidates = host.candidates(user_id)?;
    if candidates.is_empty() {
        fail_claim(&store, &claimed, "no_harness_available", now_ms)?;
        return Ok(());
    }
    for candidate in candidates {
        let conversation_id = match host.create_parent(user_id, thread_id, &title, &candidate) {
            Ok(id) => id,
            Err(_) => continue,
        };
        let bound = store.bind_claimed_run_job_parent(
            user_id,
            &claimed.run.id,
            &claimed.worker_id,
            claimed.fence,
            &conversation_id,
            now_ms,
        )?;
        if bound.is_none() {
            return host.close_parent(user_id, &conversation_id);
        }
        if host
            .send_objective(user_id, &conversation_id, &claimed.objective)
            .is_err()
        {
            return close_then_fail_claim(
                host,
                &store,
                &claimed,
                &conversation_id,
                "objective_dispatch_failed",
                now_ms,
            );
        }
        match store.start_bound_run_job(
            user_id,
            &claimed.run.id,
            &claimed.worker_id,
            claimed.fence,
            &conversation_id,
            now_ms,
        ) {
            Ok(Some(_)) => return Ok(()),
            Ok(None) => {
                return close_then_fail_claim(
                    host,
                    &store,
                    &claimed,
                    &conversation_id,
                    "parent_start_not_confirmed",
                    now_ms,
                );
            }
            Err(error) => {
                let cleanup = close_then_fail_claim(
                    host,
                    &store,
                    &claimed,
                    &conversation_id,
                    "parent_start_failed",
                    now_ms,
                );
                cleanup?;
                return Err(error);
            }
        }
    }
    fail_claim(&store, &claimed, "parent_start_failed", now_ms)
}

fn close_then_fail_claim<H: ParentSessionHost>(
    host: &H,
    store: &Store,
    claimed: &ClaimedRunJob,
    conversation_id: &str,
    reason_code: &str,
    now_ms: i64,
) -> Result<(), String> {
    let cleanup = host.close_parent(&claimed.run.user_id, conversation_id);
    let failed = fail_claim(store, claimed, reason_code, now_ms);
    match (cleanup, failed) {
        (Err(error), _) => Err(error),
        (Ok(()), result) => result,
    }
}

fn fail_claim(
    store: &Store,
    claimed: &ClaimedRunJob,
    reason_code: &str,
    now_ms: i64,
) -> Result<(), String> {
    let _ = store.fail_run_job(
        &claimed.run.user_id,
        &claimed.run.id,
        &claimed.worker_id,
        claimed.fence,
        reason_code,
        now_ms,
    )?;
    Ok(())
}

#[cfg(test)]
#[path = "scheduled/tests.rs"]
mod tests;
