use rusqlite::{params, OptionalExtension, Transaction};
use serde::Serialize;

use super::board::read_goal;
use super::schedule::{schedule_from_row, SCHEDULE_COLUMNS};
use super::{GoalRecord, GoalSchedule, RunRecord};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RepositoryProjection {
    canonical_remote: String,
    repository_origin: &'static str,
    project_name: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct GoalProjectionPayload<'a> {
    #[serde(flatten)]
    repository: RepositoryProjection,
    key: &'a str,
    slug: &'a str,
    title: &'a str,
    objective: &'a str,
    origin: super::GoalOrigin,
    priority: super::GoalPriority,
    plan_id: Option<&'a str>,
    schedule: Option<&'a crate::goal::schedule::Schedule>,
    schedule_state: Option<crate::goal::schedule::ScheduleState>,
    max_run_seconds: Option<i64>,
    deleted: bool,
    version: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RunProjectionPayload {
    goal_version: i64,
    trigger: super::RunTrigger,
    phase: crate::goal::RunPhase,
    progress_summary: Option<String>,
    outcome: Option<crate::goal::RunOutcome>,
    attempt_no: i64,
    scheduled_for: Option<String>,
    started_at: Option<String>,
    ended_at: Option<String>,
    version: i64,
}

fn canonical_remote(remote_url: &str) -> String {
    let raw = remote_url.trim();
    if raw.is_empty() {
        return String::new();
    }
    let strip = |path: &str| {
        path.trim_end_matches('/')
            .trim_end_matches(".git")
            .trim_end_matches('/')
            .to_string()
    };
    if let Some((prefix, path)) = raw.split_once(':') {
        if let Some((_, host)) = prefix.split_once('@') {
            if !host.is_empty() && !path.starts_with("//") {
                return format!("{}/{}", host.to_lowercase(), strip(path));
            }
        }
    }
    if let Some((host, path)) = raw
        .split_once("://")
        .and_then(|(_, rest)| rest.split_once('/'))
    {
        let host = host
            .rsplit_once('@')
            .map(|(_, host)| host)
            .unwrap_or(host)
            .to_lowercase();
        return format!("{host}/{}", strip(path));
    }
    strip(raw)
}

fn repository_projection(
    transaction: &Transaction<'_>,
    goal: &GoalRecord,
) -> Result<RepositoryProjection, String> {
    let (name, remote_url): (String, Option<String>) = transaction
        .query_row(
            "SELECT name,remote_url FROM repositories
             WHERE id=?1 AND user_id=?2 AND deleted_at IS NULL",
            params![&goal.repository_id, &goal.user_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(super::super::db_error)?;
    let canonical_remote = canonical_remote(remote_url.as_deref().unwrap_or_default());
    let repository_origin = if canonical_remote.is_empty() {
        "local"
    } else {
        "remote"
    };
    Ok(RepositoryProjection {
        canonical_remote,
        repository_origin,
        project_name: name,
    })
}

fn goal_schedule(
    transaction: &Transaction<'_>,
    goal: &GoalRecord,
) -> Result<Option<GoalSchedule>, String> {
    transaction
        .query_row(
            &format!(
                "SELECT {SCHEDULE_COLUMNS} FROM goals AS goal
                 WHERE goal.id=?1 AND goal.user_id=?2
                   AND goal.schedule_json IS NOT NULL AND goal.schedule_state IS NOT NULL"
            ),
            params![&goal.id, &goal.user_id],
            schedule_from_row,
        )
        .optional()
        .map_err(super::super::db_error)
}

pub(super) fn goal_payload(
    transaction: &Transaction<'_>,
    goal: &GoalRecord,
) -> Result<String, String> {
    let repository = repository_projection(transaction, goal)?;
    let schedule = if goal.archived_at_ms.is_none() {
        goal_schedule(transaction, goal)?
    } else {
        None
    };
    serde_json::to_string(&GoalProjectionPayload {
        repository,
        key: goal.key.as_str(),
        slug: goal.slug.as_str(),
        title: &goal.title,
        objective: &goal.objective,
        origin: goal.origin,
        priority: goal.priority,
        plan_id: goal.plan_id.as_deref(),
        schedule: schedule.as_ref().map(|schedule| &schedule.schedule),
        schedule_state: schedule.as_ref().map(|schedule| schedule.state),
        max_run_seconds: schedule.as_ref().map(|schedule| schedule.max_run_seconds),
        deleted: goal.archived_at_ms.is_some(),
        version: goal.version,
    })
    .map_err(|_| "Goal projection is not serializable.".to_string())
}

pub(super) fn run_payload(run: &RunRecord) -> Result<String, String> {
    serde_json::to_string(&RunProjectionPayload {
        goal_version: run.goal_version,
        trigger: run.trigger,
        phase: run.phase,
        progress_summary: safe_progress_summary(&run.brief_snapshot),
        outcome: run.outcome,
        attempt_no: run.attempt_no,
        scheduled_for: run.scheduled_for_ms.map(to_rfc3339),
        started_at: run.started_at_ms.map(to_rfc3339),
        ended_at: run.ended_at_ms.map(to_rfc3339),
        version: run.version,
    })
    .map_err(|_| "Run projection is not serializable.".to_string())
}

const MAX_PROGRESS_SUMMARY_CHARS: usize = 280;

/// Convert the durable run brief into the only agent-authored prose that can
/// leave the device. Local paths and worktree identifiers are never projected.
fn safe_progress_summary(value: &str) -> Option<String> {
    let mut words = Vec::new();
    let mut worktree_values_to_skip = 0;

    for word in value.split_whitespace() {
        if worktree_values_to_skip > 0 {
            worktree_values_to_skip = if is_worktree_label(word) { 1 } else { 0 };
            continue;
        }
        if is_absolute_path(word) {
            words.push("[local path]".to_string());
            continue;
        }
        if is_worktree_reference(word) {
            words.push("local workspace".to_string());
            worktree_values_to_skip = usize::from(!has_inline_worktree_value(word));
            continue;
        }
        words.push(word.to_string());
    }

    let summary = words.join(" ");
    let bounded: String = summary.chars().take(MAX_PROGRESS_SUMMARY_CHARS).collect();
    (!bounded.trim().is_empty()).then_some(bounded)
}

fn is_worktree_label(value: &str) -> bool {
    matches!(
        value
            .trim_matches(|character: char| !character.is_ascii_alphabetic())
            .to_ascii_lowercase()
            .as_str(),
        "name" | "path"
    )
}

fn is_absolute_path(value: &str) -> bool {
    starts_absolute_path(value) || value.split(['=', ':']).skip(1).any(starts_absolute_path)
}

fn starts_absolute_path(value: &str) -> bool {
    let value = value.trim_start_matches(|character: char| {
        matches!(character, '\'' | '"' | '(' | '[' | '{' | '<')
    });
    let bytes = value.as_bytes();
    value.starts_with('/')
        || value.starts_with("~/")
        || value.starts_with("~\\")
        || (bytes.len() >= 3
            && bytes[0].is_ascii_alphabetic()
            && bytes[1] == b':'
            && matches!(bytes[2], b'/' | b'\\'))
}

fn is_worktree_reference(value: &str) -> bool {
    value
        .trim_matches(|character: char| {
            !character.is_ascii_alphanumeric() && character != '_' && character != '-'
        })
        .to_ascii_lowercase()
        .contains("worktree")
}

fn has_inline_worktree_value(value: &str) -> bool {
    let lowered = value.to_ascii_lowercase();
    let Some(index) = lowered.find("worktree") else {
        return false;
    };
    let suffix = &value[index + "worktree".len()..];
    let Some(separator) = suffix.find([':', '=']) else {
        return false;
    };
    !suffix[separator + 1..]
        .trim_matches(|character: char| {
            matches!(character, '\'' | '"' | '`' | ',' | ';' | ')' | ']' | '}')
        })
        .is_empty()
}

fn to_rfc3339(ms: i64) -> String {
    chrono::DateTime::from_timestamp_millis(ms)
        .unwrap_or_else(|| chrono::DateTime::from_timestamp_millis(0).expect("epoch is valid"))
        .to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

pub(super) fn read_goal_for_projection(
    transaction: &Transaction<'_>,
    user_id: &str,
    goal_id: &str,
) -> Result<Option<GoalRecord>, String> {
    read_goal(transaction, user_id, goal_id)
}
