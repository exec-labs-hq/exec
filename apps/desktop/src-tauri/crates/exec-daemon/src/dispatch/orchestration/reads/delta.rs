//! The cursor-paged worker list.
//!
//! It exists so an orchestrator can decide well without paying for a full run
//! snapshot on every turn.

use exec_domain::reliability::ServiceError;
use exec_domain::store::orchestration::{WORKER_DIGEST_PAGE_MAX, WORKER_DIGEST_START};
use serde::Deserialize;

use super::super::support::store_error;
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
pub(in crate::dispatch::orchestration) fn list_workers(
    services: &Services,
    context: &RequestContext,
    args: ListWorkersArgs,
) -> Result<serde_json::Value, ServiceError> {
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
