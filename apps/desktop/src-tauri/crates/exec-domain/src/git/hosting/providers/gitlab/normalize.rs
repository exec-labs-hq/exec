use super::super::identity::ProviderRepository;
use crate::reliability::ServiceError;
use serde_json::{json, Value};

pub(super) fn text<'a>(value: &'a Value, key: &str) -> &'a str {
    value.get(key).and_then(Value::as_str).unwrap_or("")
}

pub(super) fn note(note: &Value, mr_url: &str) -> Value {
    let id = note["id"].as_u64();
    let position = &note["position"];
    let new_side = position["new_line"].is_number();
    json!({
        "id":id.map(|id|id.to_string()).unwrap_or_default(),"databaseId":id,
        "author":note.pointer("/author/username").and_then(Value::as_str).unwrap_or("ghost"),
        "body":text(note,"body"),"url":format!("{mr_url}#note_{}",id.unwrap_or(0)),
        "createdAt":text(note,"created_at"),
        "path":position.get(if new_side{"new_path"}else{"old_path"}),
        "line":position.get(if new_side{"new_line"}else{"old_line"}),"diffHunk":null
    })
}

pub(super) fn discussion(value: &Value, mr_url: &str, head: &str) -> Value {
    let notes: Vec<_> = value["notes"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|note| note["system"].as_bool() != Some(true))
        .collect();
    let empty = Value::Null;
    let first = notes.first().copied().unwrap_or(&empty);
    let position = &first["position"];
    json!({
        "id":text(value,"id"),"path":position["new_path"].as_str().or_else(||position["old_path"].as_str()).unwrap_or(""),
        "line":position.get("new_line").filter(|line|line.is_number()).or_else(||position.get("old_line")),
        "isResolved":first["resolved"].as_bool().unwrap_or(false),
        "isOutdated":position["head_sha"].as_str().is_some_and(|sha|sha!=head),
        "comments":notes.into_iter().map(|item|note(item,mr_url)).collect::<Vec<_>>(),
        "pageInfo":{"hasNextPage":false,"endCursor":null}
    })
}

pub(super) fn file(value: &Value) -> Value {
    let diff = text(value, "diff");
    let additions = diff.lines().filter(|line| line.starts_with('+')).count();
    let deletions = diff.lines().filter(|line| line.starts_with('-')).count();
    let status = if value["new_file"] == true {
        "ADDED"
    } else if value["deleted_file"] == true {
        "DELETED"
    } else if value["renamed_file"] == true {
        "RENAMED"
    } else {
        "MODIFIED"
    };
    json!({"path":text(value,"new_path"),"additions":additions,"deletions":deletions,"changeType":status,"viewerViewedState":"UNVIEWED"})
}

pub(super) fn pipeline(
    value: &Value,
    mr: &Value,
    repo: &ProviderRepository,
) -> Result<Value, ServiceError> {
    super::trust::pipeline(value, mr, repo)?;
    let raw = text(value, "status");
    let complete = matches!(raw, "success" | "failed" | "canceled" | "skipped");
    let conclusion = match raw {
        "success" => "SUCCESS",
        "failed" => "FAILURE",
        "canceled" => "CANCELLED",
        "skipped" => "SKIPPED",
        _ => "",
    };
    Ok(
        json!({"id":value["id"].as_u64().map(|id|id.to_string()).unwrap_or_default(),
        "name":format!("{} pipeline",text(value,"ref")),"status":if complete{"COMPLETED"}else{"IN_PROGRESS"},
        "conclusion":conclusion,"detailsUrl":text(value,"web_url")}),
    )
}

pub(super) fn approvals(value: &Value, mr: &Value) -> Vec<Value> {
    value["approved_by"].as_array().into_iter().flatten().map(|entry|{
        let user=&entry["user"];
            json!({"id":format!("approval-{}",user["id"]),"author":text(user,"username"),"body":"","state":"APPROVED", "submittedAt":text(entry,"approved_at"),"url":text(mr,"web_url")})
    }).collect()
}

pub(super) fn review_decision(approvals: &Value) -> &'static str {
    if approvals["approvals_left"]
        .as_u64()
        .is_some_and(|left| left > 0)
    {
        "REVIEW_REQUIRED"
    } else if approvals["approved"].as_bool() == Some(true) {
        "APPROVED"
    } else {
        ""
    }
}

pub(super) fn metadata(mr: &Value) -> Value {
    let state = match text(mr, "state") {
        "merged" => "MERGED",
        "closed" => "CLOSED",
        _ => "OPEN",
    };
    let mergeable = if mr["has_conflicts"] == true {
        "CONFLICTING"
    } else if text(mr, "detailed_merge_status") == "mergeable"
        || text(mr, "merge_status") == "can_be_merged"
    {
        "MERGEABLE"
    } else {
        "UNKNOWN"
    };
    json!({"number":mr["iid"],"title":text(mr,"title"),"body":text(mr,"description"),"url":text(mr,"web_url"),"state":state,
        "isDraft":mr["draft"].as_bool().or_else(||mr["work_in_progress"].as_bool()).unwrap_or(false),
        "baseRefName":text(mr,"target_branch"),"headRefName":text(mr,"source_branch"),"headRefOid":text(mr,"sha"),"mergeable":mergeable})
}
