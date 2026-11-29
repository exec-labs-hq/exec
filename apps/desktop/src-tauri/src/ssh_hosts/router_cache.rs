//! Byte-bounded aggregate cache and event transformer for SSH host routing.
//!
//! Enforces an explicit byte cap (`MAX_CACHE_BYTES`), subtracts previous entry bytes
//! on overwrite, guards async writes with `epoch`, and clears entries on removal
//! or account transition.

use std::collections::HashMap;
use std::sync::Mutex;

use exec_daemon::client::DaemonEvent;
use serde_json::{Map, Value};

use super::qualify::{qualify_id, qualify_outbound_value};
use super::router_session::ConnectionStamp;

const MAX_CACHE_BYTES: usize = 4 * 1024 * 1024;

#[derive(Default)]
struct CachedHostSlice {
    epoch: u64,
    workspace: Option<Value>,
    workspace_bytes: usize,
    loops: Option<Vec<Value>>,
    loops_bytes: usize,
}

#[derive(Default)]
struct CacheInner {
    total_bytes: usize,
    entries: HashMap<(String, String, u64), CachedHostSlice>,
}

#[derive(Default)]
pub(super) struct SshHostAggregateCache {
    inner: Mutex<CacheInner>,
}

impl SshHostAggregateCache {
    pub(super) fn put_workspace(&self, stamp: &ConnectionStamp, workspace: Value) {
        let new_bytes = estimate_json_bytes(&workspace);
        let Ok(mut guard) = self.inner.lock() else {
            return;
        };
        let key = (
            stamp.user_id.clone(),
            stamp.host_id.clone(),
            stamp.auth_epoch,
        );
        if guard
            .entries
            .get(&key)
            .is_some_and(|cur| stamp.generation < cur.epoch)
        {
            return;
        }
        let old_bytes = guard.entries.get(&key).map_or(0, |cur| cur.workspace_bytes);
        let projected = guard
            .total_bytes
            .saturating_sub(old_bytes)
            .saturating_add(new_bytes);
        if projected > MAX_CACHE_BYTES {
            return;
        }
        guard.total_bytes = projected;
        let slot = guard.entries.entry(key).or_default();
        slot.epoch = stamp.generation;
        slot.workspace = Some(workspace);
        slot.workspace_bytes = new_bytes;
    }

    pub(super) fn put_loops(&self, stamp: &ConnectionStamp, loops: Vec<Value>) {
        let new_bytes: usize = loops.iter().map(estimate_json_bytes).sum();
        let Ok(mut guard) = self.inner.lock() else {
            return;
        };
        let key = (
            stamp.user_id.clone(),
            stamp.host_id.clone(),
            stamp.auth_epoch,
        );
        if guard
            .entries
            .get(&key)
            .is_some_and(|cur| stamp.generation < cur.epoch)
        {
            return;
        }
        let old_bytes = guard.entries.get(&key).map_or(0, |cur| cur.loops_bytes);
        let projected = guard
            .total_bytes
            .saturating_sub(old_bytes)
            .saturating_add(new_bytes);
        if projected > MAX_CACHE_BYTES {
            return;
        }
        guard.total_bytes = projected;
        let slot = guard.entries.entry(key).or_default();
        slot.epoch = stamp.generation;
        slot.loops = Some(loops);
        slot.loops_bytes = new_bytes;
    }

    pub(super) fn get_workspace(
        &self,
        user_id: &str,
        host_id: &str,
        auth_epoch: u64,
    ) -> Option<Value> {
        self.inner
            .lock()
            .ok()?
            .entries
            .get(&(user_id.to_owned(), host_id.to_owned(), auth_epoch))?
            .workspace
            .clone()
    }

    pub(super) fn get_loops(
        &self,
        user_id: &str,
        host_id: &str,
        auth_epoch: u64,
    ) -> Option<Vec<Value>> {
        self.inner
            .lock()
            .ok()?
            .entries
            .get(&(user_id.to_owned(), host_id.to_owned(), auth_epoch))?
            .loops
            .clone()
    }

    pub(super) fn remove_host(&self, user_id: &str, host_id: &str) {
        self.retain_entries(|(owner, host, _)| !(owner == user_id && host == host_id));
    }

    pub(super) fn retain_only_account(&self, active_user_id: Option<&str>, auth_epoch: u64) {
        self.retain_entries(|(owner, _, epoch)| {
            active_user_id == Some(owner.as_str()) && *epoch == auth_epoch
        });
    }

    fn retain_entries(&self, keep: impl FnMut(&(String, String, u64)) -> bool) {
        let Ok(mut guard) = self.inner.lock() else {
            return;
        };
        let mut keep = keep;
        guard.entries.retain(|key, _| keep(key));
        guard.total_bytes = guard
            .entries
            .values()
            .map(|e| e.workspace_bytes.saturating_add(e.loops_bytes))
            .sum();
    }
}

pub(super) fn merge_workspace_values(
    mut local: Value,
    remote_slices: Vec<Value>,
    include_archived: bool,
) -> Value {
    let Some(root) = local.as_object_mut() else {
        return local;
    };
    let mut repos = root
        .remove("repositories")
        .and_then(|v| v.as_array().cloned())
        .unwrap_or_default();
    let mut threads = root
        .remove("threads")
        .and_then(|v| v.as_array().cloned())
        .unwrap_or_default();
    for slice in remote_slices {
        if let Some(r_arr) = slice.get("repositories").and_then(Value::as_array) {
            repos.extend(r_arr.iter().cloned());
        }
        if let Some(t_arr) = slice.get("threads").and_then(Value::as_array) {
            for thread in t_arr {
                let active = include_archived
                    || thread
                        .get("state")
                        .and_then(Value::as_str)
                        .is_none_or(|s| s == "active");
                if active {
                    threads.push(thread.clone());
                }
            }
        }
    }
    root.insert("repositories".into(), Value::Array(repos));
    root.insert("threads".into(), Value::Array(threads));
    local
}

pub(super) fn merge_loop_values(local: Value, remote_lists: Vec<Vec<Value>>) -> Value {
    let mut combined = local.as_array().cloned().unwrap_or_default();
    for list in remote_lists {
        combined.extend(list);
    }
    Value::Array(combined)
}

pub(super) fn transform_remote_event(
    host_id: &str,
    event: DaemonEvent,
    is_client_pty: bool,
) -> (String, Value) {
    for prefix in ["pty-data-", "pty-exit-", "pty-sync-"] {
        if let Some(raw_id) = event.name.strip_prefix(prefix) {
            if is_client_pty {
                return (event.name, event.payload);
            }
            let next_name = format!("{prefix}{}", qualify_id(host_id, raw_id));
            let next_payload = qualify_outbound_value(host_id, None, &event.payload);
            return (next_name, next_payload);
        }
    }
    if event.name == "harness:resynchronise" {
        if let Value::String(session_id) = &event.payload {
            return (event.name, Value::String(qualify_id(host_id, session_id)));
        }
    }
    (
        event.name,
        qualify_outbound_value(host_id, None, &event.payload),
    )
}

fn estimate_json_bytes(value: &Value) -> usize {
    match value {
        Value::Null | Value::Bool(_) | Value::Number(_) => 8,
        Value::String(s) => s.len() + 16,
        Value::Array(arr) => 16 + arr.iter().map(estimate_json_bytes).sum::<usize>(),
        Value::Object(Map { .. }) => {
            16 + value.as_object().map_or(0, |m| {
                m.iter()
                    .map(|(k, v)| k.len() + estimate_json_bytes(v))
                    .sum()
            })
        }
    }
}
