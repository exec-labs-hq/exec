//! The cursor-paged worker list and the advisory capacity snapshot.
//!
//! Both exist so an orchestrator can decide well without either re-deriving
//! daemon policy or paying for a full run snapshot on every turn.

use exec_domain::reliability::ServiceError;
use exec_domain::store::orchestration::{CapacitySnapshot, WORKER_DIGEST_PAGE_MAX, WORKER_DIGEST_START};
use serde::Deserialize;

use super::super::support::{active_org, limits_from, store_error};
use crate::dispatch::RequestContext;
use crate::services::Services;

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub(in crate::dispatch::orchestration) struct ListWorkersArgs {
    thread_id: String,
    /// Opaque cursor from a previous page. Absent reads from the beginning.
    #[serde(default)]
    since: Option<String>,
    #[serde(default)]
    limit: Option<i64>,
}

/// Workers whose state changed after `since`, plus the next cursor.
///
/// The drain runs first so a request that just became startable is reflected
/// in this answer rather than in the next one. An orchestrator polling this
/// endpoint is the most common trigger for capacity having freed up.
pub(in crate::dispatch::orchestration) fn list_workers(
    services: &Services,
    context: &RequestContext,
    args: ListWorkersArgs,
) -> Result<serde_json::Value, ServiceError> {
    super::super::delegation::pump_queue(services, context);
    let page = services
        .store
        .worker_digests_since(
            &context.principal.user_id,
            &args.thread_id,
            args.since.as_deref().unwrap_or(WORKER_DIGEST_START),
            args.limit.unwrap_or(WORKER_DIGEST_PAGE_MAX),
            services.now_ms(),
        )
        .map_err(store_error)?;
    super::super::super::support::to_json(&page)
}

/// Capacity for one run, or `None` when no thread was named.
///
/// Returned as part of the catalog so a single call answers both halves of
/// the question an orchestrator actually has: who may take this work, and is
/// there room for them right now.
pub(in crate::dispatch::orchestration) fn capacity_for(
    services: &Services,
    context: &RequestContext,
    thread_id: Option<&str>,
) -> Option<CapacitySnapshot> {
    let thread_id = thread_id?;
    let organization_id = active_org(&context.principal).ok()?;
    let settings = services
        .runtime
        .block_on(exec_domain::cloud_api::orchestration::get_settings(
            services.cloud.as_ref(),
            organization_id,
        ))
        .unwrap_or_default();
    services
        .store
        .capacity_snapshot(
            &context.principal.user_id,
            thread_id,
            limits_from(settings),
        )
        .ok()
}
