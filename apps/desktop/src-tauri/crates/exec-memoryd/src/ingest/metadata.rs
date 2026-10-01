//! Bounded redaction for optional, untrusted event metadata.

use serde_json::Value;

use super::redact::scrub_secrets;

const MAX_METADATA_BYTES: usize = 64 * 1024;
const MAX_SECRET_VALUES: usize = 64;
const MAX_SECRET_BYTES: usize = 512;

pub fn sanitize(
    metadata: &Value,
    home_dir: Option<&str>,
    workspace_root: Option<&str>,
) -> Option<String> {
    if serde_json::to_vec(metadata).ok()?.len() > MAX_METADATA_BYTES {
        return None;
    }
    let mut secrets = Vec::new();
    if !collect_secrets(metadata, &mut secrets) {
        return None;
    }
    let mut safe = metadata.clone();
    redact_value(&mut safe, &secrets, home_dir, workspace_root);
    let serialized = serde_json::to_string(&safe).ok()?;
    (serialized.len() <= MAX_METADATA_BYTES).then_some(serialized)
}

fn collect_secrets(value: &Value, secrets: &mut Vec<String>) -> bool {
    match value {
        Value::Object(fields) => fields.iter().all(|(key, child)| {
            if is_secret_key(key) {
                if let Some(value) = child.as_str().filter(|value| value.len() >= 8) {
                    if value.len() > MAX_SECRET_BYTES || secrets.len() >= MAX_SECRET_VALUES {
                        return false;
                    }
                    secrets.push(value.into());
                }
                true
            } else {
                collect_secrets(child, secrets)
            }
        }),
        Value::Array(items) => items.iter().all(|item| collect_secrets(item, secrets)),
        _ => true,
    }
}

fn redact_value(
    value: &mut Value,
    secrets: &[String],
    home_dir: Option<&str>,
    workspace_root: Option<&str>,
) {
    match value {
        Value::Object(fields) => {
            for (key, child) in fields {
                if is_secret_key(key) {
                    *child = Value::String("[REDACTED]".into());
                } else {
                    redact_value(child, secrets, home_dir, workspace_root);
                }
            }
        }
        Value::Array(items) => {
            for item in items {
                redact_value(item, secrets, home_dir, workspace_root);
            }
        }
        Value::String(content) => {
            let mut safe = scrub_secrets(content, home_dir, workspace_root).content;
            for secret in secrets {
                safe = safe.replace(secret, "[REDACTED]");
            }
            *content = safe;
        }
        _ => {}
    }
}

fn is_secret_key(key: &str) -> bool {
    let normalized: String = key
        .chars()
        .filter(char::is_ascii_alphanumeric)
        .flat_map(char::to_lowercase)
        .collect();
    [
        "password",
        "secret",
        "token",
        "apikey",
        "authorization",
        "credential",
        "privatekey",
    ]
    .iter()
    .any(|word| normalized.contains(word))
}
