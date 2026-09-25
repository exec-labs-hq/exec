//! Shared signing and canonicalization for the file control plane.
//!
//! `execctl` signs an outbox request and the daemon verifies it. Both sides
//! must produce byte-for-byte identical canonical input and derive the same
//! key, so the one algorithm lives here rather than in two crates that can
//! silently drift. execctl reaches this module through `exec_daemon`, which it
//! already links, so nothing heavier is pulled into the sandboxed CLI. A stable
//! signing vector is asserted below and re-asserted from execctl, so any change
//! to these bytes fails loudly in both crates.

use serde_json::Value;
use sha2::{Digest, Sha256};
use zeroize::Zeroize;

/// Domain separator prepended to the canonical request bytes before signing.
pub const REQUEST_SIGNATURE_PREFIX: &[u8] = b"exec.file-control-plane/request-signature/1\n";

const KEY_EXTRACT_SALT: &[u8] = b"exec.file-control-plane/hkdf-extract/1";
const KEY_INFO_PREFIX: &[u8] = b"exec.file-control-plane/request-key/1\n";

/// HMAC-SHA256 built from the audited `sha2` primitive, zeroizing every
/// intermediate that is derived from the key.
pub fn hmac_sha256(key: &[u8], message: &[u8]) -> [u8; 32] {
    let mut normalized_key = [0_u8; 64];
    if key.len() > normalized_key.len() {
        normalized_key[..32].copy_from_slice(&Sha256::digest(key));
    } else {
        normalized_key[..key.len()].copy_from_slice(key);
    }
    let mut inner_key = [0x36_u8; 64];
    let mut outer_key = [0x5c_u8; 64];
    for (index, byte) in normalized_key.iter().enumerate() {
        inner_key[index] ^= byte;
        outer_key[index] ^= byte;
    }
    let mut inner_hash = Sha256::new();
    inner_hash.update(inner_key);
    inner_hash.update(message);
    let mut inner: [u8; 32] = inner_hash.finalize().into();
    let mut outer_hash = Sha256::new();
    outer_hash.update(outer_key);
    outer_hash.update(inner);
    let output = outer_hash.finalize().into();
    normalized_key.zeroize();
    inner_key.zeroize();
    outer_key.zeroize();
    inner.zeroize();
    output
}

/// Derive the per-request signing key from a worker's capability, bound to its
/// run, worker id, and attempt generation. A stale generation therefore yields
/// a different key, so an old signed file cannot pass verification.
///
/// `PRK = HMAC(salt, capability)`, then the first HKDF-expand block over the
/// length-delimited run/worker/generation context.
pub fn derive_request_key(
    capability: &str,
    run_id: &str,
    worker_id: &str,
    generation: i64,
) -> [u8; 32] {
    let mut prk = hmac_sha256(KEY_EXTRACT_SALT, capability.as_bytes());
    let generation = generation.to_string();
    let mut info = Vec::with_capacity(
        KEY_INFO_PREFIX.len() + run_id.len() + worker_id.len() + generation.len() + 64,
    );
    info.extend_from_slice(KEY_INFO_PREFIX);
    append_field(&mut info, "run", run_id.as_bytes());
    append_field(&mut info, "worker", worker_id.as_bytes());
    append_field(&mut info, "generation", generation.as_bytes());
    info.push(1);
    let key = hmac_sha256(&prk, &info);
    prk.zeroize();
    info.zeroize();
    key
}

/// The exact bytes both sides sign. Every field is length-delimited so a
/// delimiter inside a worker id or a JSON string cannot shift a boundary, and
/// the JSON args are canonicalized (sorted keys) so equal values sign equally.
#[allow(clippy::too_many_arguments)]
pub fn canonical_request_bytes(
    schema: &str,
    run: &str,
    worker: &str,
    generation: i64,
    id: &str,
    op: &str,
    args: &Value,
    created_at: &str,
    nonce: &str,
) -> Vec<u8> {
    let mut output = Vec::with_capacity(512);
    output.extend_from_slice(REQUEST_SIGNATURE_PREFIX);
    append_field(&mut output, "schema", schema.as_bytes());
    append_field(&mut output, "run", run.as_bytes());
    append_field(&mut output, "worker", worker.as_bytes());
    append_field(&mut output, "generation", generation.to_string().as_bytes());
    append_field(&mut output, "id", id.as_bytes());
    append_field(&mut output, "op", op.as_bytes());
    let mut canonical_args = String::new();
    canonical_json(args, &mut canonical_args);
    append_field(&mut output, "args", canonical_args.as_bytes());
    append_field(&mut output, "createdAt", created_at.as_bytes());
    append_field(&mut output, "nonce", nonce.as_bytes());
    output
}

fn append_field(output: &mut Vec<u8>, name: &str, value: &[u8]) {
    output.extend_from_slice(name.as_bytes());
    output.push(b'=');
    output.extend_from_slice(value.len().to_string().as_bytes());
    output.push(b':');
    output.extend_from_slice(value);
    output.push(b'\n');
}

fn canonical_json(value: &Value, output: &mut String) {
    match value {
        Value::Null => output.push_str("null"),
        Value::Bool(value) => output.push_str(if *value { "true" } else { "false" }),
        Value::Number(value) => output.push_str(&value.to_string()),
        Value::String(value) => output.push_str(
            &serde_json::to_string(value).expect("serializing a JSON string cannot fail"),
        ),
        Value::Array(values) => {
            output.push('[');
            for (index, value) in values.iter().enumerate() {
                if index > 0 {
                    output.push(',');
                }
                canonical_json(value, output);
            }
            output.push(']');
        }
        Value::Object(values) => {
            let mut entries = values.iter().collect::<Vec<_>>();
            entries.sort_unstable_by(|(left, _), (right, _)| left.as_bytes().cmp(right.as_bytes()));
            output.push('{');
            for (index, (key, value)) in entries.into_iter().enumerate() {
                if index > 0 {
                    output.push(',');
                }
                output.push_str(
                    &serde_json::to_string(key).expect("serializing a JSON key cannot fail"),
                );
                output.push(':');
                canonical_json(value, output);
            }
            output.push('}');
        }
    }
}

#[cfg(test)]
mod tests {
    use base64::Engine;

    use super::*;

    #[test]
    fn canonical_json_sorts_nested_object_keys() {
        let value = serde_json::json!({ "z": { "b": 2, "a": 1 }, "a": true });
        let mut encoded = String::new();
        canonical_json(&value, &mut encoded);
        assert_eq!(encoded, r#"{"a":true,"z":{"a":1,"b":2}}"#);
    }

    /// The one stable vector. execctl re-asserts this exact string, so signing
    /// can never drift across the crates unnoticed.
    #[test]
    fn signing_vector_is_stable() {
        let canonical = canonical_request_bytes(
            "exec.request/1",
            "run-1",
            "worker-1",
            2,
            "01J7QA8Z9K2M4P6R8T0V2W4X6Y",
            "orchestration_stop_worker",
            &serde_json::json!({ "worker_id": "worker-1", "nested": { "z": true, "a": 1 } }),
            "2026-09-21T17:08:20.000Z",
            "9f2c1a7e4b",
        );
        let key = derive_request_key("capability", "run-1", "worker-1", 2);
        assert_eq!(
            base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(hmac_sha256(&key, &canonical)),
            "og_qLbHYYCo3nPuxcE0YAt2LzFbLlDdCOth2UdyWF10"
        );
    }
}
