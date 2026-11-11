//! The usage outbox: usage that happened on this device and still has to reach the cloud.
//!
//! Why here: SQLite is owned by this process, so the desktop shell cannot read or settle outbox rows
//! itself. The shell asks for the next batch, posts it to the organization that owned it when it
//! happened, and then reports what the cloud said. Nothing here talks to the cloud.

use exec_domain::reliability::ServiceError;
use serde::{Deserialize, Serialize};

use super::support::{db_error, decode, to_json, unsupported};
use crate::dispatch::RequestContext;
use crate::services::Services;

/// A batch is never larger than this, whatever the caller asks, so one call stays short.
const MAX_BATCH: i64 = 200;

pub(super) fn supports(name: &str) -> bool {
    matches!(name, "usage_outbox_next" | "usage_outbox_settle")
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct NextArgs {
    limit: i64,
    expected_user_id: Option<String>,
}

/// What the cloud decided about a batch. `Synced` is final; `Unsendable` retires events the cloud
/// proved it will never accept, with a short safe code and never a server message.
#[derive(Deserialize)]
#[serde(tag = "outcome", rename_all = "snake_case", deny_unknown_fields)]
enum Settle {
    Synced {
        request_ids: Vec<String>,
        expected_user_id: Option<String>,
    },
    Unsendable {
        request_ids: Vec<String>,
        expected_user_id: Option<String>,
        reason: String,
    },
}

/// The next batch and who owned it. `organization_id` is `null` for history from before
/// organizations, which still goes to the user-scoped route.
#[derive(Serialize)]
#[serde(rename_all = "snake_case")]
struct Batch<'a> {
    organization_id: &'a Option<String>,
    events: &'a [exec_domain::store::PendingUsageEvent],
}

pub(super) fn dispatch(
    services: &Services,
    context: &RequestContext,
    name: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    match name {
        "usage_outbox_next" => {
            let args: NextArgs = decode(payload)?;
            check_owner(context, args.expected_user_id.as_deref())?;
            let limit = args.limit.clamp(1, MAX_BATCH);
            match services
                .store
                .next_unsynced_usage_batch(&context.principal.user_id, limit)
                .map_err(db_error)?
            {
                None => to_json(&Option::<()>::None),
                Some((organization_id, events)) => to_json(&Batch {
                    organization_id: &organization_id,
                    events: &events,
                }),
            }
        }
        "usage_outbox_settle" => {
            let now = services.now_ms();
            match decode(payload)? {
                Settle::Synced {
                    request_ids,
                    expected_user_id,
                } => {
                    check_owner(context, expected_user_id.as_deref())?;
                    for id in &request_ids {
                        services
                            .store
                            .mark_usage_synced(&context.principal.user_id, id, now)
                            .map_err(db_error)?;
                    }
                }
                Settle::Unsendable {
                    request_ids,
                    reason,
                    expected_user_id,
                } => {
                    check_owner(context, expected_user_id.as_deref())?;
                    services
                        .store
                        .mark_usage_unsendable(
                            &context.principal.user_id,
                            &request_ids,
                            &reason,
                            now,
                        )
                        .map_err(db_error)?;
                }
            }
            to_json(&())
        }
        other => Err(unsupported(other)),
    }
}

/// This is a denial fence for an already admitted drain, never a principal override.
fn check_owner(context: &RequestContext, expected: Option<&str>) -> Result<(), ServiceError> {
    if expected.is_some_and(|user| user != context.principal.user_id) {
        return Err(ServiceError::new(
            "account_changed",
            "Your account changed. Try again.",
            true,
        ));
    }
    Ok(())
}

#[cfg(test)]
#[path = "usage_outbox_tests.rs"]
mod tests;
