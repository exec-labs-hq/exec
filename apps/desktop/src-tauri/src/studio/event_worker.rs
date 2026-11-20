//! Checked project event processing stays off the child's reader callback.
use std::sync::atomic::Ordering;
use std::sync::Arc;

use serde_json::{json, Value};
use tokio::sync::Semaphore;

use super::{
    blobs::BlobExchange, deadline::Deadline, host::Connection, response_validation, state::Project,
    watcher,
};

pub(super) struct RetainedEvent<'a> {
    pub(super) project: Arc<Project>,
    pub(super) connection: Arc<Connection>,
    pub(super) generation: u64,
    pub(super) blobs: &'a Arc<BlobExchange>,
    pub(super) io: Arc<Semaphore>,
    pub(super) current: &'a (dyn Fn() -> bool + Sync),
    pub(super) fail: &'a (dyn Fn() + Sync),
    pub(super) publish: &'a (dyn Fn(&str, Value) + Sync),
}

impl RetainedEvent<'_> {
    fn publish_current(&self, name: &str, data: Value) {
        if (self.current)() && self.project.generation.load(Ordering::Acquire) == self.generation {
            (self.publish)(name, data);
        }
    }
}

pub(super) async fn process_project_event(retained: RetainedEvent<'_>, name: &str, data: Value) {
    if !matches!(
        name,
        "sync.update"
            | "history.changed"
            | "project.conflict"
            | "project.catalogChanged"
            | "project.saved"
            | "project.saveFailed"
            | "generation.changed"
            | "run.changed"
    ) || !(retained.current)()
    {
        return;
    }
    let data = match retained
        .blobs
        .receive(
            retained.project.clone(),
            retained.connection.clone(),
            data,
            Deadline::command(),
            retained.io.clone(),
        )
        .await
    {
        Ok(data) => data,
        Err(_) => {
            if (retained.current)() {
                (retained.fail)();
            }
            return;
        }
    };
    if !(retained.current)() {
        return;
    }
    if data.get("projectId").and_then(Value::as_str) != Some(retained.project.id.as_str()) {
        (retained.fail)();
        return;
    }
    // An obsolete targeted client has no effects, even if its DTO is malformed.
    if name == "history.changed" {
        if let Some(client) = data.get("clientId").and_then(Value::as_str) {
            if !retained.project.clients.lock().is_ok_and(|clients| {
                clients
                    .get(client)
                    .is_some_and(|binding| binding.active(retained.generation))
            }) {
                return;
            }
        }
    }
    let valid = match name {
        "sync.update" => response_validation::sync_event(&data),
        "history.changed" => response_validation::history_event(&data),
        "project.conflict" => response_validation::conflict_event(&data),
        _ => Ok(()),
    };
    if valid.is_err() {
        if (retained.current)() {
            (retained.fail)();
        }
        return;
    }
    let forwarded = match name {
        "sync.update" => Some(("studio://sync", data)),
        "history.changed" => Some(("studio://history", data)),
        "project.conflict" => Some(("studio://conflict", data)),
        // The common retained-project check already validated the sole projectId field.
        "project.catalogChanged" if data.as_object().is_some_and(|body| body.len() == 1) => Some((
            super::events::CATALOG_CHANGED,
            super::events::catalog_change(&retained.project.grant.thread_id),
        )),
        "project.saved" => {
            let Some(map) = data.get("fileHashes").and_then(Value::as_object) else {
                return;
            };
            let valid = map.iter().all(|(file, hash)| {
                watcher::persisted_file(file)
                    && hash.as_str().is_some_and(|hash| {
                        hash.len() == 64
                            && hash
                                .bytes()
                                .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
                    })
            });
            if !valid || !data.get("at").is_some_and(Value::is_string) {
                return;
            }
            if let Ok(mut hashes) = retained.project.saved_hashes.lock() {
                *hashes = map
                    .iter()
                    .filter_map(|(file, hash)| {
                        hash.as_str().map(|hash| (file.clone(), hash.to_owned()))
                    })
                    .collect();
            }
            Some((
                "studio://saved",
                json!({"projectId":retained.project.id,"at":data["at"]}),
            ))
        }
        "project.saveFailed" => Some((
            "studio://save-failed",
            json!({"projectId":retained.project.id,
            "message":"Canvas could not save this change. Your edit is still available."}),
        )),
        "generation.changed" => Some(("studio://generation", data)),
        "run.changed" => Some(("studio://run", data)),
        _ => None,
    };
    if let Some((name, data)) = forwarded {
        retained.publish_current(name, data);
    }
}

#[cfg(test)]
mod tests;
