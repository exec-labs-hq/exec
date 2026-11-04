//! Inbox operations.
//!
//! These mirror `src/notifications/commands.rs`. Every one is workspace scoped:
//! the workspace is the principal's organization. A person's own Loop notices
//! live in the local partition and show in every workspace, including none,
//! so reads and the person's own marks and dismissals always cover it. A
//! producer's reconcile still needs a workspace, because it resolves what it
//! does not mention. A mutation broadcasts the same
//! `exec://notifications-changed` refresh to every window.

use exec_domain::event_sink::EventScope;
use exec_domain::reliability::ServiceError;
use exec_domain::store::notifications::{InboxCursor, InboxFilter, NotificationWrite};
use serde::Deserialize;

use super::support::{decode, to_json, unsupported};
use crate::dispatch::RequestContext;
use crate::services::Services;

const CHANGED: &str = "exec://notifications-changed";

pub(super) fn supports(name: &str) -> bool {
    matches!(
        name,
        "exec_list_notifications"
            | "exec_resolve_notification_target"
            | "exec_notification_summary"
            | "exec_mark_notifications_read"
            | "exec_dismiss_notification"
            | "exec_reconcile_notifications"
    )
}

pub(super) fn dispatch(
    services: &Services,
    context: &RequestContext,
    name: &str,
    payload: serde_json::Value,
) -> Result<serde_json::Value, ServiceError> {
    let principal = &context.principal;
    // The workspace a notification belongs to. None is an ordinary state.
    let scope = principal
        .organization_id
        .clone()
        .map(|organization_id| (principal.user_id.clone(), organization_id));

    let user = principal.user_id.clone();
    let org = principal.organization_id.clone().unwrap_or_default();

    match name {
        "exec_resolve_notification_target" => {
            let args: ResolveArgs = decode(payload)?;
            let target = services
                .store
                .resolve_notification_target(&user, &args.notification_id)
                .map_err(refused)?;
            to_json(&target)
        }
        "exec_list_notifications" => {
            let args: ListArgs = decode(payload)?;
            let (filter, source) = match (args.filter.as_str(), args.source) {
                ("needs_action", _) => (InboxFilter::NeedsAction, None),
                ("source", Some(source)) => (InboxFilter::Source, Some(source)),
                _ => (InboxFilter::All, None),
            };
            let after = match (args.after_occurred_at_ms, args.after_id) {
                (Some(occurred_at_ms), Some(id)) => Some(InboxCursor { occurred_at_ms, id }),
                _ => None,
            };
            let rows = services
                .store
                .list_notifications(&user, &org, filter, source.as_deref(), after)
                .map_err(refused)?;
            to_json(&rows)
        }
        "exec_notification_summary" => {
            let summary = services
                .store
                .notification_summary(&user, &org)
                .map_err(refused)?;
            to_json(&summary)
        }
        "exec_mark_notifications_read" => {
            let args: MarkReadArgs = decode(payload)?;
            services
                .store
                .mark_notifications_read(&user, &org, &args.ids, services.now_ms())
                .map_err(refused)?;
            broadcast_changed(services);
            to_json(&())
        }
        "exec_dismiss_notification" => {
            let args: DismissArgs = decode(payload)?;
            services
                .store
                .dismiss_notification(&user, &org, &args.id, services.now_ms())
                .map_err(refused)?;
            broadcast_changed(services);
            to_json(&())
        }
        "exec_reconcile_notifications" => {
            let Some((user, org)) = scope else {
                return to_json(&());
            };
            let args: ReconcileArgs = decode(payload)?;
            // Personal task notices come from native durable state only. The
            // renderer is not a producer for them.
            if args.source == "personal" {
                return Err(refused("That notification kind is not available.".into()));
            }
            let now = services.now_ms();
            let writes: Vec<NotificationWrite> = args
                .open
                .into_iter()
                .map(|condition| condition.into_write(now))
                .collect();
            services
                .store
                .reconcile_notifications(&user, &org, &args.source, &writes, now)
                .map_err(refused)?;
            broadcast_changed(services);
            to_json(&())
        }
        other => Err(unsupported(other)),
    }
}

fn broadcast_changed(services: &Services) {
    use exec_domain::event_sink::EventSink;
    services
        .events
        .publish(EventScope::Everyone, CHANGED, serde_json::Value::Null);
}

/// A store refusal, with the same code and copy the desktop adapter used.
fn refused(message: String) -> ServiceError {
    ServiceError::new("notification_refused", message, false)
}

#[derive(Deserialize)]
struct ListArgs {
    filter: String,
    source: Option<String>,
    after_occurred_at_ms: Option<i64>,
    after_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
struct ResolveArgs {
    notification_id: String,
}

#[derive(Deserialize)]
struct MarkReadArgs {
    ids: Vec<String>,
}

#[derive(Deserialize)]
struct DismissArgs {
    id: String,
}

#[derive(Deserialize)]
struct ReconcileArgs {
    source: String,
    open: Vec<OpenCondition>,
}

/// One condition a producer reports as open. Field names are camelCase to match
/// the established renderer wire shape.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OpenCondition {
    kind: String,
    subject_id: String,
    subject_kind: String,
    group_key: Option<String>,
    project_id: Option<String>,
    reason_code: Option<String>,
    params: serde_json::Value,
    item_count: Option<i64>,
    occurred_at_ms: Option<i64>,
}

impl OpenCondition {
    fn into_write(self, now: i64) -> NotificationWrite {
        let params = serde_json::to_string(&self.params).unwrap_or_else(|_| "{}".into());
        NotificationWrite {
            dedupe_key: format!("{}:{}", self.kind, self.subject_id),
            kind: self.kind,
            subject_kind: self.subject_kind,
            subject_id: self.subject_id,
            group_key: self.group_key,
            project_id: self.project_id,
            reason_code: self.reason_code,
            params,
            item_count: self.item_count.unwrap_or(1).max(1),
            occurred_at_ms: self.occurred_at_ms.unwrap_or(now),
        }
    }
}

#[cfg(test)]
#[path = "notifications_tests.rs"]
mod tests;
