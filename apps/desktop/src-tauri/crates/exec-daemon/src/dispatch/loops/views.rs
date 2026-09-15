//! Renderer projections derived from durable Loop state.

use exec_domain::loops::runtime::PassHealth;
use exec_domain::reliability::ServiceError;
use exec_domain::store::loops::{LoopRecord, LoopViewDetails, RunRecord, SyncHealth};
use serde::Serialize;

use super::support::store_error;
use crate::services::Services;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct LoopView {
    #[serde(flatten)]
    definition: LoopRecord,
    project_name: String,
    latest_run: Option<RunRecord>,
    latest_decision: Option<AdmissionDecisionView>,
    sync_state: SyncState,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct AdmissionDecisionView {
    decided_at_ms: i64,
    occurrence_ms: Option<i64>,
    decision: String,
    reason_code: String,
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "kebab-case")]
enum SyncState {
    Synced,
    WaitingForConnection,
    NeedsAttention,
}

pub(super) fn view(services: &Services, record: LoopRecord) -> Result<LoopView, ServiceError> {
    let details = services
        .store
        .loop_view_details(&record.id)
        .map_err(store_error)?;
    Ok(assemble(record, details))
}

pub(super) fn assemble(record: LoopRecord, details: LoopViewDetails) -> LoopView {
    LoopView {
        definition: record,
        project_name: details.project_name,
        latest_run: details.latest_run,
        latest_decision: details
            .latest_decision
            .map(|decision| AdmissionDecisionView {
                decided_at_ms: decision.decided_at_ms,
                occurrence_ms: decision.occurrence_ms,
                decision: decision.decision,
                reason_code: decision.reason_code,
            }),
        sync_state: match details.sync {
            SyncHealth::Clear => SyncState::Synced,
            SyncHealth::Pending => SyncState::WaitingForConnection,
            SyncHealth::Dead => SyncState::NeedsAttention,
        },
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct StartOutcome {
    pub(super) run_id: Option<String>,
    pub(super) admitted: bool,
    pub(super) reason_code: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct LoopDiagnostics {
    subsystems: Vec<LoopHealthView>,
    waiting_depth: i64,
    executing_depth: i64,
    projects_at_capacity: i64,
    oldest_waiting_age_ms: Option<i64>,
    outbox_depth: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct LoopHealthView {
    subsystem: String,
    state: &'static str,
    last_success_ms: Option<i64>,
    last_failure_ms: Option<i64>,
    last_failure_reason: Option<String>,
}

pub(super) fn diagnostics(
    services: &Services,
    user_id: &str,
) -> Result<LoopDiagnostics, ServiceError> {
    let now = services.now_ms();
    let depths = services
        .store
        .loop_queue_depths(user_id, now)
        .map_err(store_error)?;
    let mut subsystems: Vec<LoopHealthView> = services
        .loop_runtime
        .health_snapshot()
        .into_iter()
        .map(|(name, pass)| LoopHealthView {
            subsystem: name.to_owned(),
            state: pass_state(&pass, now),
            last_success_ms: pass.last_success_ms,
            last_failure_ms: pass.last_failure_ms,
            last_failure_reason: pass.last_failure_reason.map(str::to_owned),
        })
        .collect();
    subsystems.sort_by(|left, right| left.subsystem.cmp(&right.subsystem));
    Ok(LoopDiagnostics {
        subsystems,
        waiting_depth: depths.waiting,
        executing_depth: depths.executing,
        projects_at_capacity: depths.projects_at_capacity,
        oldest_waiting_age_ms: depths.oldest_waiting_at_ms.map(|at| (now - at).max(0)),
        outbox_depth: depths.outbox,
    })
}

fn pass_state(pass: &PassHealth, now_ms: i64) -> &'static str {
    const STALE_MS: i64 = 5 * 60 * 1000;
    match (pass.last_success_ms, pass.last_failure_ms) {
        (_, Some(failure)) if Some(failure) > pass.last_success_ms => "failed",
        (Some(success), _) if now_ms - success > STALE_MS => "delayed",
        (Some(_), _) => "healthy",
        (None, Some(_)) => "failed",
        (None, None) => "unknown",
    }
}
