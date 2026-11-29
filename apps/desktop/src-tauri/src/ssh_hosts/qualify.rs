//! Host-qualified resource ID (`ssh_<16hex>__<raw_id>`) and virtual POSIX path
//! (`/__exec_ssh__/ssh_<16hex>/<remote_path>`) encoding, conflict detection, and rewriting.

use exec_domain::reliability::ServiceError;
use serde_json::{Map, Value};

use super::qualify_keys::{
    is_non_entity_collection_key, is_outbound_id_key, is_outbound_path_key, is_path_key,
    is_prose_key, is_strict_parent_entity_key,
};
use super::types::{LOCAL_HOST_ID, VIRTUAL_SSH_PREFIX};

pub fn is_valid_ssh_host_id(id: &str) -> bool {
    id.len() == 20
        && id.starts_with("ssh_")
        && id.as_bytes()[4..]
            .iter()
            .all(|b| matches!(*b, b'0'..=b'9' | b'a'..=b'f'))
}

pub fn parse_remote_id(value: &str) -> Option<(&str, &str)> {
    let (host_id, remainder) = value.split_at_checked(20)?;
    if !is_valid_ssh_host_id(host_id) {
        return None;
    }
    let raw = remainder
        .strip_prefix("__")
        .or_else(|| remainder.strip_prefix('~'))
        .or_else(|| remainder.strip_prefix("::"))?;
    (!raw.is_empty()).then_some((host_id, raw))
}

pub fn qualify_id(host_id: &str, raw_id: &str) -> String {
    if host_id == LOCAL_HOST_ID || raw_id.is_empty() {
        return raw_id.to_owned();
    }
    if let Some((existing, inner)) = parse_remote_id(raw_id) {
        if existing == host_id {
            return format!("{host_id}__{inner}");
        }
    }
    format!("{host_id}__{raw_id}")
}

pub fn parse_remote_path(path: &str) -> Option<(&str, String)> {
    let after = path.strip_prefix("/__exec_ssh__/")?;
    let (host_id, remainder) = after.split_at_checked(20)?;
    if !is_valid_ssh_host_id(host_id) {
        return None;
    }
    if remainder.is_empty() || remainder == "/" {
        return Some((host_id, "/".to_owned()));
    }
    if !remainder.starts_with('/') || remainder.split('/').any(|seg| seg == "..") {
        return None;
    }
    Some((host_id, remainder.to_owned()))
}

pub fn qualify_path(host_id: &str, remote_path: &str) -> String {
    if host_id == LOCAL_HOST_ID || remote_path.is_empty() {
        return remote_path.to_owned();
    }
    if let Some((existing, inner)) = parse_remote_path(remote_path) {
        if existing == host_id {
            return qualify_path(host_id, &inner);
        }
    }
    let trimmed = remote_path.trim_start_matches('/');
    if trimmed.is_empty() {
        format!("{VIRTUAL_SSH_PREFIX}/{host_id}/")
    } else {
        format!("{VIRTUAL_SSH_PREFIX}/{host_id}/{trimmed}")
    }
}

pub fn cross_host_conflict() -> ServiceError {
    ServiceError::new(
        "cross_host_conflict",
        "Choose items on the same host.",
        false,
    )
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TargetHost {
    Local,
    Remote(String),
}

pub fn resolve_and_strip_inbound(
    explicit_host_id: Option<&str>,
    payload: &Value,
) -> Result<(TargetHost, Value), ServiceError> {
    let mut detected_remote: Option<String> = None;
    let mut saw_local_anchor = false;

    if let Some(host_id) = explicit_host_id {
        if host_id == LOCAL_HOST_ID {
            saw_local_anchor = true;
        } else if is_valid_ssh_host_id(host_id) {
            detected_remote = Some(host_id.to_owned());
        } else {
            return Err(ServiceError::new(
                "invalid_host_id",
                "Choose a valid SSH host.",
                false,
            ));
        }
    }

    scan_inbound_hosts(
        None,
        payload,
        explicit_host_id.is_some(),
        &mut detected_remote,
        &mut saw_local_anchor,
    )?;

    if detected_remote.is_some() && saw_local_anchor {
        return Err(cross_host_conflict());
    }
    match detected_remote {
        Some(host_id) => Ok((
            TargetHost::Remote(host_id.clone()),
            strip_for_host(&host_id, None, payload),
        )),
        None => Ok((TargetHost::Local, payload.clone())),
    }
}

fn scan_inbound_hosts(
    key: Option<&str>,
    value: &Value,
    has_explicit_host: bool,
    detected_remote: &mut Option<String>,
    saw_local_anchor: &mut bool,
) -> Result<(), ServiceError> {
    match value {
        Value::Object(map) => {
            for (k, v) in map {
                scan_inbound_hosts(
                    Some(k),
                    v,
                    has_explicit_host,
                    detected_remote,
                    saw_local_anchor,
                )?;
            }
        }
        Value::Array(items) => {
            for item in items {
                scan_inbound_hosts(
                    key,
                    item,
                    has_explicit_host,
                    detected_remote,
                    saw_local_anchor,
                )?;
            }
        }
        Value::String(s) => {
            let Some(k) = key else { return Ok(()) };
            if is_prose_key(k) || s.is_empty() {
                return Ok(());
            }
            if s.starts_with("/__exec_ssh__/") {
                let (h, _) = parse_remote_path(s).ok_or_else(|| {
                    ServiceError::new("invalid_remote_path", "Invalid remote path.", false)
                })?;
                merge_remote(detected_remote, h)?;
            } else if let Some((h, _)) = parse_remote_id(s) {
                merge_remote(detected_remote, h)?;
            } else if s
                .strip_prefix("local__")
                .or_else(|| s.strip_prefix("local~"))
                .or_else(|| s.strip_prefix("local::"))
                .is_some_and(|r| !r.is_empty())
                || (!has_explicit_host
                    && ((is_path_key(k) && s.starts_with('/')) || is_strict_parent_entity_key(k)))
            {
                *saw_local_anchor = true;
            }
        }
        _ => {}
    }
    Ok(())
}

fn merge_remote(slot: &mut Option<String>, candidate: &str) -> Result<(), ServiceError> {
    match slot {
        Some(existing) if existing != candidate => Err(cross_host_conflict()),
        Some(_) => Ok(()),
        None => {
            *slot = Some(candidate.to_owned());
            Ok(())
        }
    }
}

fn strip_for_host(host_id: &str, key: Option<&str>, value: &Value) -> Value {
    match value {
        Value::Object(map) => {
            let mut next = Map::with_capacity(map.len());
            for (k, v) in map {
                next.insert(k.clone(), strip_for_host(host_id, Some(k), v));
            }
            Value::Object(next)
        }
        Value::Array(items) => Value::Array(
            items
                .iter()
                .map(|item| strip_for_host(host_id, key, item))
                .collect(),
        ),
        Value::String(s) if !key.is_some_and(is_prose_key) => {
            if let Some((h, remote_path)) = parse_remote_path(s) {
                if h == host_id {
                    return Value::String(remote_path);
                }
            }
            if let Some((h, raw_id)) = parse_remote_id(s) {
                if h == host_id {
                    return Value::String(raw_id.to_owned());
                }
            }
            Value::String(s.clone())
        }
        other => other.clone(),
    }
}

pub fn qualify_outbound_value(host_id: &str, parent_key: Option<&str>, value: &Value) -> Value {
    if host_id == LOCAL_HOST_ID {
        return value.clone();
    }
    match value {
        Value::Object(map) => {
            let skip_id = parent_key.is_some_and(is_non_entity_collection_key)
                || (map.contains_key("harnessId") && map.contains_key("tier"));
            let mut next = Map::with_capacity(map.len());
            for (k, v) in map {
                let transformed = match v {
                    Value::String(s) if !s.is_empty() => {
                        if is_outbound_path_key(k) && s.starts_with('/') {
                            Value::String(qualify_path(host_id, s))
                        } else if (k == "id" && !skip_id) || is_outbound_id_key(k) {
                            Value::String(qualify_id(host_id, s))
                        } else {
                            Value::String(s.clone())
                        }
                    }
                    _ => qualify_outbound_value(host_id, Some(k), v),
                };
                next.insert(k.clone(), transformed);
            }
            Value::Object(next)
        }
        Value::Array(items) => Value::Array(
            items
                .iter()
                .map(|item| qualify_outbound_value(host_id, parent_key, item))
                .collect(),
        ),
        other => other.clone(),
    }
}
