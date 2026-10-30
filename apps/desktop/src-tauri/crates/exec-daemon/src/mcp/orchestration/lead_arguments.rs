//! Strict decoding of the delegation tools' arguments: delegate, status, stop, and lease.

use exec_domain::orchestration::delegate_item::DelegateItem;
use exec_domain::orchestration::refusal::ServiceRefusal;
use exec_domain::orchestration::service::DelegateRequest;
use exec_domain::orchestration::types::SwarmIsolation;
use exec_domain::store::orchestration::{LeaseAction, PageCursor, StatusQuery, StopMode};
use serde_json::Value;

use super::arguments::{bad, object, optional, required, text, texts};

const DELEGATE_FIELDS: [&str; 2] = ["items", "window"];
const ITEM_FIELDS: [&str; 10] = [
    "name",
    "role",
    "spec",
    "task",
    "title",
    "agent",
    "isolation",
    "baseCommitSha",
    "dependsOn",
    "key",
];
const STATUS_FIELDS: [&str; 6] = ["since", "path", "state", "page", "include", "limit"];
const STOP_FIELDS: [&str; 3] = ["target", "mode", "reason"];
const LEASE_FIELDS: [&str; 3] = ["action", "winnerPath", "reason"];
const STATES: [&str; 13] = [
    "queued",
    "blocked",
    "starting",
    "running",
    "asking",
    "waiting",
    "idle",
    "quiet",
    "finishing",
    "done",
    "failed",
    "stopped",
    "expired",
];
const STOP_REASON_MAX: usize = 500;
const LEASE_REASON_MAX: usize = 200;

pub(super) fn delegate(arguments: &Value) -> Result<DelegateRequest, ServiceRefusal> {
    let object = object(arguments, &DELEGATE_FIELDS, "")?;
    let items = required(object, "", "items", |v| v.as_array())?
        .iter()
        .enumerate()
        .map(|(index, item)| delegate_item(item, index))
        .collect::<Result<Vec<_>, _>>()?;
    let window = optional(object, "", "window", |v| {
        v.as_u64().and_then(|w| u32::try_from(w).ok())
    })?;
    Ok(DelegateRequest { items, window })
}

fn delegate_item(value: &Value, index: usize) -> Result<DelegateItem, ServiceRefusal> {
    let prefix = format!("items[{index}].");
    let item = object(value, &ITEM_FIELDS, &prefix)?;
    let isolation = optional(item, &prefix, "isolation", |v| {
        v.as_str().and_then(SwarmIsolation::parse)
    })?
    .unwrap_or(SwarmIsolation::Shared);
    // A spec is an object whose own fields the role resolver names when they are wrong.
    let spec = optional(item, &prefix, "spec", |v| v.is_object().then(|| v.clone()))?;
    Ok(DelegateItem {
        name: optional(item, &prefix, "name", text)?,
        role: optional(item, &prefix, "role", text)?,
        spec,
        task: required(item, &prefix, "task", text)?,
        title: optional(item, &prefix, "title", text)?,
        agent: optional(item, &prefix, "agent", text)?,
        isolation,
        base_commit_sha: optional(item, &prefix, "baseCommitSha", text)?,
        depends_on: optional(item, &prefix, "dependsOn", texts)?.unwrap_or_default(),
        key: optional(item, &prefix, "key", text)?,
    })
}

pub(super) fn status(arguments: &Value) -> Result<StatusQuery, ServiceRefusal> {
    let object = object(arguments, &STATUS_FIELDS, "")?;
    let since = optional(object, "", "since", |v| {
        // The cursor arrives as a JSON string, and agents often hand it back with its quotes.
        let cursor = v.as_str()?.trim().trim_matches('"');
        cursor.parse::<i64>().ok().filter(|n| *n >= 0)
    })?;
    let state = optional(object, "", "state", |v| {
        v.as_str()
            .filter(|s| STATES.contains(s))
            .map(str::to_string)
    })?;
    let page = optional(object, "", "page", |v| parse_page(v.as_str()?))?;
    let include = optional(object, "", "include", |v| {
        v.as_array()?
            .iter()
            .map(|part| {
                part.as_str()
                    .filter(|s| ["roster", "inbox", "messages"].contains(s))
            })
            .collect::<Option<Vec<_>>>()
    })?;
    // Without `include`, a call is the common one: who is below me, and what has been said to me.
    let wants = |part: &str| {
        include
            .as_ref()
            .map_or(part != "messages", |list| list.contains(&part))
    };
    Ok(StatusQuery {
        since,
        path: optional(object, "", "path", text)?,
        state,
        page,
        roster: wants("roster"),
        inbox: wants("inbox"),
        messages: wants("messages"),
        limit: optional(object, "", "limit", Value::as_i64)?,
    })
}

/// The page cursor as `<created ms>:<worker id>`.
fn parse_page(text: &str) -> Option<PageCursor> {
    let (created, id) = text.split_once(':')?;
    Some((created.parse().ok()?, id.to_string())).filter(|(_, id): &(i64, String)| !id.is_empty())
}

pub(super) fn page_text(page: &PageCursor) -> String {
    format!("{}:{}", page.0, page.1)
}

pub(super) struct StopCall {
    pub target: String,
    pub mode: StopMode,
}

pub(super) fn stop(arguments: &Value) -> Result<StopCall, ServiceRefusal> {
    let object = object(arguments, &STOP_FIELDS, "")?;
    let mode = optional(object, "", "mode", |v| match v.as_str()? {
        "stop" => Some(StopMode::Stop),
        "interrupt" => Some(StopMode::Interrupt),
        _ => None,
    })?
    .unwrap_or(StopMode::Stop);
    let reason = optional(object, "", "reason", text)?;
    if reason.is_some_and(|r| r.chars().count() > STOP_REASON_MAX) {
        return Err(bad("reason"));
    }
    Ok(StopCall {
        target: required(object, "", "target", text)?,
        mode,
    })
}

pub(super) enum LeaseCall {
    Action(LeaseAction),
    Promote { winner_path: String },
}

pub(super) fn lease(arguments: &Value) -> Result<LeaseCall, ServiceRefusal> {
    let object = object(arguments, &LEASE_FIELDS, "")?;
    let action = required(object, "", "action", |v| {
        v.as_str()
            .filter(|a| ["acquire", "release", "status", "promote"].contains(a))
            .map(str::to_string)
    })?;
    let winner = optional(object, "", "winnerPath", text)?;
    let reason = optional(object, "", "reason", text)?;
    if reason.is_some_and(|r| r.chars().count() > LEASE_REASON_MAX) {
        return Err(bad("reason"));
    }
    match (action.as_str(), winner) {
        ("promote", Some(winner_path)) => Ok(LeaseCall::Promote { winner_path }),
        ("promote", None) => Err(bad("winnerPath")),
        (_, Some(_)) => Err(bad("winnerPath")),
        ("acquire", None) => Ok(LeaseCall::Action(LeaseAction::Acquire)),
        ("release", None) => Ok(LeaseCall::Action(LeaseAction::Release)),
        (_, None) => Ok(LeaseCall::Action(LeaseAction::Status)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn since(value: Value) -> Option<i64> {
        status(&json!({ "since": value }))
            .ok()
            .and_then(|q| q.since)
    }

    #[test]
    fn a_cursor_handed_back_with_its_quotes_still_marks_what_was_read() {
        assert_eq!(since(json!("4")), Some(4));
        assert_eq!(since(json!("\"4\"")), Some(4));
        assert_eq!(since(json!(" 4 ")), Some(4));
    }

    #[test]
    fn a_cursor_that_is_not_a_count_is_still_refused() {
        assert!(status(&json!({ "since": "abc" })).is_err());
        assert!(status(&json!({ "since": "-1" })).is_err());
    }
}
