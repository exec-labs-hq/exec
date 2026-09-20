use std::collections::HashMap;
use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;

use crate::goal::{RunOutcome, RunPhase};
use crate::store::goals::{OpenRunCondition, RunNotice};
use crate::store::notifications::NotificationWrite;
use crate::store::Store;

use super::PassOutcome;

/// The shell-owned notification delivery channel.
///
/// Goal state remains durable in this crate. A host decides whether and how to
/// show an operating-system notification after that state has been reconciled.
pub trait GoalNotificationDelivery: Send + Sync {
    fn deliver<'a>(
        &'a self,
        store: &'a Arc<Store>,
        user_id: &'a str,
    ) -> Pin<Box<dyn Future<Output = Result<(), &'static str>> + Send + 'a>>;
}

/// Put what Goals know into the inbox, then let the inbox decide who to tell.
///
/// Two paths, because Goals have two kinds of fact.
///
/// Something that *happened* - a Run became ready - comes from the durable
/// effect queue, keyed by the Run and its version, so a pass that runs twice
/// writes one row.
///
/// Something that is *true right now* - a Run is blocked, failed, or out of
/// time and nobody has acknowledged it - is reconciled from the Run rows
/// themselves. That is what makes retrying a Run, acknowledging it, or deleting
/// its Goal close the notification without any of them having to remember to.
pub async fn notification_pass(
    delivery: &dyn GoalNotificationDelivery,
    store: &Arc<Store>,
    user_id: &str,
) -> PassOutcome {
    let claim_store = store.clone();
    let claim_user = user_id.to_string();
    let Ok(Ok(happened)) = tokio::task::spawn_blocking(move || {
        claim_store.claim_run_notifications(&claim_user, now_ms())
    })
    .await
    else {
        return Err("notification_claim_failed");
    };

    let write_store = store.clone();
    let write_user = user_id.to_string();
    let recorded = tokio::task::spawn_blocking(move || {
        let now = now_ms();
        for notice in &happened {
            // Only the event. The conditions are reconciled below, and writing
            // them from here as well would be two owners for one row.
            let write = event_write(notice, now);
            write_store.upsert_notification(&write_user, &notice.organization_id, &write, now)?;
        }
        Ok::<(), String>(())
    })
    .await;
    if !matches!(recorded, Ok(Ok(()))) {
        return Err("notification_write_failed");
    }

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
        // account has Goals in is reconciled on every pass, including the ones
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
                "goals",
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

    // Whether anybody is interrupted about any of it is not Goals' decision.
    delivery.deliver(store, user_id).await
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

fn params_for(label: &str, goal_id: &str) -> String {
    serde_json::json!({ "label": label, "goalId": goal_id }).to_string()
}

fn event_write(notice: &RunNotice, occurred_at_ms: i64) -> NotificationWrite {
    let kind = notification_kind(notice.phase, notice.outcome);
    NotificationWrite {
        kind: kind.into(),
        dedupe_key: format!("{kind}:{}:{}", notice.run_id, notice.run_version),
        subject_kind: "run".into(),
        subject_id: notice.run_id.clone(),
        group_key: Some(format!("goal:{}", notice.goal_id)),
        project_id: Some(notice.repository_id.clone()),
        reason_code: notice.outcome.map(outcome_reason),
        params: params_for(&notice.goal_title, &notice.goal_id),
        item_count: 1,
        occurred_at_ms,
    }
}

fn condition_write(condition: &OpenRunCondition) -> NotificationWrite {
    let kind = notification_kind(condition.phase, condition.outcome);
    NotificationWrite {
        kind: kind.into(),
        // Keyed on the Run, so a condition observed on every pass for a week is
        // one row that has been true for a week.
        dedupe_key: format!("{kind}:{}", condition.run_id),
        subject_kind: "run".into(),
        subject_id: condition.run_id.clone(),
        group_key: Some(format!("goal:{}", condition.goal_id)),
        project_id: Some(condition.repository_id.clone()),
        reason_code: condition.outcome.map(outcome_reason),
        params: params_for(&condition.goal_title, &condition.goal_id),
        item_count: 1,
        occurred_at_ms: condition.occurred_at_ms,
    }
}

fn notification_kind(phase: RunPhase, outcome: Option<RunOutcome>) -> &'static str {
    match (phase, outcome) {
        (RunPhase::Settled, Some(RunOutcome::Succeeded)) => "goals.run.ready",
        (RunPhase::Settled, Some(RunOutcome::Failed)) => "goals.run.failed",
        (RunPhase::Settled, Some(RunOutcome::TimeLimitExceeded)) => "goals.run.time_limit",
        _ => "goals.run.blocked",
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
