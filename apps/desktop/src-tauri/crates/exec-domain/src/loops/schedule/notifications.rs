use std::collections::HashMap;
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;

use crate::runs::{RunOutcome, RunPhase};
use crate::store::loops::OpenRunCondition;
use crate::store::notifications::NotificationWrite;
use crate::store::Store;

use super::PassOutcome;

/// The shell-owned notification delivery channel.
///
/// Loop state remains durable in this crate. A host decides whether and how to
/// show an operating-system notification after that state has been reconciled.
pub trait LoopNotificationDelivery: Send + Sync {
    fn deliver<'a>(
        &'a self,
        store: &'a Arc<Store>,
        user_id: &'a str,
    ) -> Pin<Box<dyn Future<Output = Result<(), &'static str>> + Send + 'a>>;
}

/// Put what Loops know into the inbox, then let the inbox decide who to tell.
///
/// A Run that paused wrote its own row in the pause transaction. What this pass
/// adds is the guarantee: every Run that is *still* stopped and unacknowledged
/// is stated again, so a lost row comes back, and retrying a Run,
/// acknowledging it, or deleting its Loop closes the row without any of them
/// having to remember to. A Run that finished well writes its `ready` event in
/// the settlement itself.
pub async fn notification_pass(
    delivery: &dyn LoopNotificationDelivery,
    store: &Arc<Store>,
    user_id: &str,
) -> PassOutcome {
    // Personal tasks read and write their own durable state in one transaction.
    // A failed pass leaves their rows as they were and never blocks delivery.
    let personal_store = store.clone();
    let personal_user = user_id.to_string();
    let _ = tokio::task::spawn_blocking(move || {
        personal_store.reconcile_personal_notifications(&personal_user, now_ms())
    })
    .await;

    let condition_store = store.clone();
    let condition_user = user_id.to_string();
    let Ok(Ok(open)) =
        tokio::task::spawn_blocking(move || condition_store.open_run_conditions(&condition_user))
            .await
    else {
        // Unknown is not resolved. Without an answer from the source, nothing
        // is reconciled - clearing alerts on a failed read would be a lie the
        // person cannot see.
        return Err("notification_conditions_failed");
    };

    let reconcile_store = store.clone();
    let reconcile_user = user_id.to_string();
    let reconciled = tokio::task::spawn_blocking(move || {
        let now = now_ms();
        // Grouped by organization, because the inbox is per organization and
        // reconciling one must not close another's rows. Every workspace this
        // account has Loops in is reconciled on every pass, including the ones
        // with nothing open - that empty answer is what closes the last row.
        let mut by_organization: HashMap<String, Vec<NotificationWrite>> = HashMap::new();
        for condition in open {
            by_organization
                .entry(condition.organization_id.clone())
                .or_default()
                .push(condition_write(&condition));
        }
        for organization_id in reconcile_store.run_organizations(&reconcile_user)? {
            let writes = by_organization.remove(&organization_id).unwrap_or_default();
            reconcile_store.reconcile_notifications(
                &reconcile_user,
                &organization_id,
                "loops",
                &writes,
                now,
            )?;
        }
        Ok::<(), String>(())
    })
    .await;
    if !matches!(reconciled, Ok(Ok(()))) {
        return Err("notification_reconcile_failed");
    }

    // Whether anybody is interrupted about any of it is not Loops' decision.
    delivery.deliver(store, user_id).await
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

fn params_for(label: &str, loop_id: &str) -> String {
    serde_json::json!({ "label": label, "loopId": loop_id }).to_string()
}

pub(crate) fn condition_write(condition: &OpenRunCondition) -> NotificationWrite {
    if let Some(write) = crate::store::loops::paused_condition_notification(condition) {
        return write;
    }
    let kind = notification_kind(condition.phase, condition.outcome);
    NotificationWrite {
        kind: kind.into(),
        // Keyed on the Run, so a condition observed on every pass for a week is
        // one row that has been true for a week.
        dedupe_key: format!("{kind}:{}", condition.run_id),
        subject_kind: "run".into(),
        subject_id: condition.run_id.clone(),
        group_key: Some(format!("goal:{}", condition.loop_id)),
        project_id: Some(condition.repository_id.clone()),
        reason_code: condition.outcome.map(outcome_reason),
        params: params_for(&condition.loop_title, &condition.loop_id),
        item_count: 1,
        occurred_at_ms: condition.occurred_at_ms,
    }
}

fn notification_kind(phase: RunPhase, outcome: Option<RunOutcome>) -> &'static str {
    match (phase, outcome) {
        (RunPhase::Settled, Some(RunOutcome::Succeeded)) => "loops.run.ready",
        (RunPhase::Settled, Some(RunOutcome::Failed)) => "loops.run.failed",
        (RunPhase::Settled, Some(RunOutcome::TimeLimitExceeded)) => "loops.run.time_limit",
        _ => "loops.run.blocked",
    }
}

fn outcome_reason(outcome: RunOutcome) -> String {
    match outcome {
        RunOutcome::Succeeded => "succeeded",
        RunOutcome::Failed => "failed",
        RunOutcome::Stopped => "stopped",
        RunOutcome::TimeLimitExceeded => "time_limit_exceeded",
    }
    .to_string()
}
