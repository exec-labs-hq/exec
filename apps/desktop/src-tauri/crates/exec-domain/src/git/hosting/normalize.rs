use super::process::unavailable;
use crate::reliability::ServiceError;
use serde_json::{json, Value};

pub(super) fn comment(node: &Value) -> Value {
    json!({"id":node["id"],"databaseId":node["databaseId"],"author":node.pointer("/author/login").and_then(Value::as_str).unwrap_or("ghost"),
        "body":node["body"],"url":node["url"],"createdAt":node["createdAt"],"path":node["path"],"line":node["line"],"diffHunk":node["diffHunk"]})
}
pub(super) fn review(node: &Value) -> Value {
    json!({"id":node["id"],"author":node.pointer("/author/login").and_then(Value::as_str).unwrap_or("ghost"),
        "body":node["body"],"state":node["state"],"submittedAt":node["submittedAt"].as_str().unwrap_or(""),"url":node["url"]})
}
pub(super) fn thread(node: &Value) -> Value {
    let mut value = node.clone();
    value["pageInfo"] = node["comments"]["pageInfo"].clone();
    value["comments"] = json!(node["comments"]["nodes"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|v| !v.is_null())
        .map(comment)
        .collect::<Vec<_>>());
    value
}
pub(super) fn check(node: &Value) -> Value {
    let field = |primary: &str, fallback: &str, default: &str| {
        node.get(primary)
            .and_then(Value::as_str)
            .or_else(|| node.get(fallback).and_then(Value::as_str))
            .unwrap_or(default)
            .to_owned()
    };
    json!({"id":node["id"],"name":field("name","context","Check"),"status":field("status","state","UNKNOWN"),
        "conclusion":field("conclusion","state",""),"detailsUrl":field("detailsUrl","targetUrl","")})
}
pub(super) fn connection(
    connection: &Value,
    map: fn(&Value) -> Value,
) -> Result<Value, ServiceError> {
    let nodes = connection["nodes"].as_array().ok_or_else(unavailable)?;
    let info: super::types::PageInfo =
        serde_json::from_value(connection["pageInfo"].clone()).map_err(|_| unavailable())?;
    if info.has_next_page && info.end_cursor.as_deref().is_none_or(str::is_empty) {
        return Err(unavailable());
    }
    Ok(
        json!({"items":nodes.iter().filter(|v|!v.is_null()).map(map).collect::<Vec<_>>(),"pageInfo":info}),
    )
}
pub(super) fn snapshot(mut node: Value) -> Result<Value, ServiceError> {
    for (name, source, map) in [
        ("comments", "comments", comment as fn(&Value) -> Value),
        ("reviews", "reviews", review),
        ("threads", "reviewThreads", thread),
        ("files", "files", Value::clone),
    ] {
        let page = connection(&node[source], map)?;
        node[name] = page["items"].clone();
        node["pageInfo"][name] = page["pageInfo"].clone();
    }
    node.as_object_mut()
        .expect("pull request object")
        .remove("reviewThreads");
    let checks = node.pointer("/commits/nodes/0/commit/statusCheckRollup/contexts");
    let page = match checks.filter(|v| !v.is_null()) {
        Some(connection_value) => connection(connection_value, check)?,
        None => json!({"items":[],"pageInfo":{"hasNextPage":false,"endCursor":null}}),
    };
    node["checks"] = page["items"].clone();
    node["pageInfo"]["checks"] = page["pageInfo"].clone();
    node.as_object_mut()
        .expect("pull request object")
        .remove("commits");
    if node["reviewDecision"].is_null() {
        node["reviewDecision"] = json!("");
    }
    Ok(node)
}
