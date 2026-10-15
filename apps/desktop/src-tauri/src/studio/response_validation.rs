//! Validate public response shapes without interpreting opaque scene updates.
use exec_domain::reliability::ServiceError;
use serde_json::{Map, Value};

mod canvas_events;
pub(super) use canvas_events::activity_event;
// Not wired into `event_worker` until the Host emits `model` (and `runId`) on generation.changed (S11).
#[cfg(test)]
pub(super) use canvas_events::generation_event;

use super::{host::errors, validation, watcher};

fn exact_object<'a>(
    value: &'a Value,
    required: &[&str],
    optional: &[&str],
) -> Result<&'a Map<String, Value>, ServiceError> {
    let object = value.as_object().ok_or_else(errors::unavailable)?;
    if required.iter().any(|key| !object.contains_key(*key))
        || object
            .keys()
            .any(|key| !required.contains(&key.as_str()) && !optional.contains(&key.as_str()))
    {
        return Err(errors::unavailable());
    }
    Ok(object)
}

pub(crate) fn history(value: &Value) -> Result<(), ServiceError> {
    let object = exact_object(
        value,
        &["revision", "canUndo", "canRedo", "undoLabel", "redoLabel"],
        &[],
    )?;
    if object["revision"]
        .as_u64()
        .is_none_or(|revision| revision > 9_007_199_254_740_991)
        || !object["canUndo"].is_boolean()
        || !object["canRedo"].is_boolean()
        || ["undoLabel", "redoLabel"]
            .iter()
            .any(|key| !object[*key].is_null() && !object[*key].is_string())
    {
        return Err(errors::unavailable());
    }
    Ok(())
}

pub(crate) fn conflict(value: &Value) -> Result<(), ServiceError> {
    let object = exact_object(value, &["externalChangedFiles", "mergeConflicts"], &[])?;
    let changed = object["externalChangedFiles"]
        .as_array()
        .ok_or_else(errors::unavailable)?;
    let merges = object["mergeConflicts"]
        .as_array()
        .ok_or_else(errors::unavailable)?;
    if changed.iter().any(|file| {
        file.as_str()
            .is_none_or(|file| !watcher::persisted_file(file))
    }) {
        return Err(errors::unavailable());
    }
    for merge in merges {
        let merge = exact_object(merge, &["pageId", "file"], &[])?;
        if merge["pageId"]
            .as_str()
            .is_none_or(|id| validation::id(id).is_err())
            || merge["file"]
                .as_str()
                .is_none_or(|file| !file.starts_with("pages/") || !watcher::persisted_file(file))
        {
            return Err(errors::unavailable());
        }
    }
    Ok(())
}

pub(crate) fn open(value: &Value, project_id: &str) -> Result<(), ServiceError> {
    let object = exact_object(
        value,
        &["projectId", "title", "update", "history", "conflict"],
        &[],
    )?;
    if object["projectId"].as_str() != Some(project_id)
        || object["title"]
            .as_str()
            .is_none_or(|title| title.is_empty() || title.chars().count() > 256)
        || !object["update"].is_string()
    {
        return Err(errors::unavailable());
    }
    history(&object["history"])?;
    conflict(&object["conflict"])
}

pub(crate) fn history_result(value: &Value, label: bool) -> Result<(), ServiceError> {
    let required: &[&str] = if label {
        &["history", "update"]
    } else {
        &["history"]
    };
    let object = exact_object(value, required, if label { &["label"] } else { &[] })?;
    if object.get("label").is_some_and(|label| !label.is_string())
        || (label && !object["update"].is_string())
    {
        return Err(errors::unavailable());
    }
    history(&object["history"])
}

pub(crate) fn project_edit(value: &Value) -> Result<(), ServiceError> {
    let object = exact_object(value, &["update", "history"], &["id"])?;
    if !object["update"].is_string()
        || object
            .get("id")
            .is_some_and(|id| id.as_str().is_none_or(|id| validation::id(id).is_err()))
    {
        return Err(errors::unavailable());
    }
    history(&object["history"])
}

pub(crate) fn empty_result(value: &Value) -> Result<(), ServiceError> {
    exact_object(value, &[], &[]).map(|_| ())
}

pub(crate) fn history_event(value: &Value) -> Result<(), ServiceError> {
    let object = exact_object(value, &["projectId", "clientId", "history"], &[])?;
    if object["clientId"]
        .as_str()
        .is_none_or(|id| validation::id(id).is_err())
    {
        return Err(errors::unavailable());
    }
    history(&object["history"])
}

pub(crate) fn conflict_event(value: &Value) -> Result<(), ServiceError> {
    let object = exact_object(value, &["projectId", "conflict"], &[])?;
    conflict(&object["conflict"])
}

pub(crate) fn sync_event(value: &Value) -> Result<(), ServiceError> {
    let object = exact_object(value, &["projectId", "update", "origin"], &["clientId"])?;
    if !object["update"].is_string()
        || object
            .get("clientId")
            .is_some_and(|id| id.as_str().is_none_or(|id| validation::id(id).is_err()))
    {
        return Err(errors::unavailable());
    }
    let origin = exact_object(
        &object["origin"],
        &["actor", "label"],
        &["clientId", "runId"],
    )?;
    if origin["label"].as_str().is_none_or(str::is_empty)
        || origin["actor"].as_str().is_none_or(|actor| {
            actor.split_once(':').is_none_or(|(kind, id)| {
                !matches!(kind, "person" | "agent" | "system")
                    || id.is_empty()
                    || id.chars().any(char::is_whitespace)
            })
        })
        || ["clientId", "runId"].iter().any(|key| {
            origin
                .get(*key)
                .is_some_and(|id| id.as_str().is_none_or(|id| validation::id(id).is_err()))
        })
    {
        return Err(errors::unavailable());
    }
    if let (Some(client), Some(owner)) = (object.get("clientId"), origin.get("clientId")) {
        if client != owner {
            return Err(errors::unavailable());
        }
    }
    Ok(())
}

#[cfg(test)]
mod canvas_event_tests;
#[cfg(test)]
mod tests;
