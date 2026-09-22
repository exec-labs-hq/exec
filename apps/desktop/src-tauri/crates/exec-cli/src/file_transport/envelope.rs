use std::time::{SystemTime, UNIX_EPOCH};

use base64::Engine;
use chrono::{SecondsFormat, Utc};
use serde::Serialize;
use serde_json::Value;
use sha2::Digest;

use crate::commands::DelegateCommand;
use crate::delegation_crypto::hmac_sha256;
use crate::identity::DelegatedIdentity;

const REQUEST_SCHEMA: &str = "exec.request/1";
const MAX_REQUEST_BYTES: usize = 256 * 1024;
const MAX_ID_BYTES: usize = 128;
const MAX_OPERATION_BYTES: usize = 256;

#[derive(Serialize)]
pub(super) struct RequestEnvelope {
    schema: &'static str,
    pub(super) id: String,
    run: String,
    worker: String,
    generation: u64,
    op: String,
    args: Value,
    #[serde(rename = "createdAt")]
    created_at: String,
    nonce: String,
    pub(super) sig: String,
}

impl RequestEnvelope {
    pub(super) fn to_json(&self) -> Result<Vec<u8>, String> {
        let body = serde_json::to_vec(self).map_err(|error| error.to_string())?;
        (body.len() <= MAX_REQUEST_BYTES)
            .then_some(body)
            .ok_or_else(|| "the delegated request is too large".to_owned())
    }
}

pub(super) fn build_request(
    identity: &DelegatedIdentity,
    command: DelegateCommand,
) -> Result<RequestEnvelope, String> {
    let run = required_identifier(identity.run_id.as_deref(), "run id")?;
    let worker = required_identifier(identity.worker_id.as_deref(), "worker id")?;
    let generation = identity
        .generation
        .ok_or_else(|| "this worker has an incomplete file-control identity".to_owned())?;
    let signing_key = identity
        .signing_key
        .as_ref()
        .ok_or_else(|| "this worker has an incomplete file-control identity".to_owned())?;
    let id = new_ulid()?;
    let op = command.operation().to_owned();
    if !valid_identifier(&op, MAX_OPERATION_BYTES) {
        return Err("the delegated operation is too large".to_owned());
    }
    let args = command.payload_with_identity(identity)?;
    let created_at = Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true);
    let nonce = uuid::Uuid::new_v4().simple().to_string();
    let mut request = RequestEnvelope {
        schema: REQUEST_SCHEMA,
        id,
        run,
        worker,
        generation,
        op,
        args,
        created_at,
        nonce,
        sig: String::new(),
    };
    let signature = hmac_sha256(signing_key.as_ref(), &canonical_bytes(&request));
    request.sig = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(signature);
    Ok(request)
}

/// The daemon reproduces these exact bytes before its constant-time HMAC
/// comparison. The serialization is shared with the daemon so the two sides
/// cannot drift.
pub(super) fn canonical_bytes(request: &RequestEnvelope) -> Vec<u8> {
    exec_daemon::file_signing::canonical_request_bytes(
        request.schema,
        &request.run,
        &request.worker,
        request.generation as i64,
        &request.id,
        &request.op,
        &request.args,
        &request.created_at,
        &request.nonce,
    )
}

fn required_identifier(value: Option<&str>, label: &str) -> Result<String, String> {
    match value {
        Some(value) if valid_identifier(value, MAX_ID_BYTES) => Ok(value.to_owned()),
        Some(_) => Err(format!("this worker has an invalid {label}")),
        None => Err(format!("this worker has no {label}")),
    }
}

fn valid_identifier(value: &str, limit: usize) -> bool {
    !value.is_empty()
        && value.len() <= limit
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
}

fn new_ulid() -> Result<String, String> {
    const CROCKFORD_BASE32: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";
    let timestamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| "the system clock is before the Unix epoch".to_owned())?
        .as_millis();
    if timestamp > ((1_u128 << 48) - 1) {
        return Err("the system clock cannot be represented as a ULID".to_owned());
    }
    // UUID v4 reserves six wire bits. Hashing it before taking the 80-bit ULID
    // entropy field mixes all 122 random bits instead of preserving those
    // fixed version and variant bits in the identifier.
    let entropy = sha2::Sha256::digest(uuid::Uuid::new_v4().as_bytes());
    let mut random_bytes = [0_u8; 16];
    random_bytes[6..].copy_from_slice(&entropy[..10]);
    let random = u128::from_be_bytes(random_bytes);
    let value = (timestamp << 80) | random;
    let mut encoded = [0_u8; 26];
    for (index, character) in encoded.iter_mut().enumerate() {
        let shift = 125 - (index * 5);
        *character = CROCKFORD_BASE32[((value >> shift) & 31) as usize];
    }
    String::from_utf8(encoded.to_vec()).map_err(|_| "could not encode the request id".to_owned())
}

#[cfg(test)]
mod tests {
    use base64::Engine;

    use super::{canonical_bytes, new_ulid, RequestEnvelope};
    use crate::delegation_crypto::{derive_signing_key, hmac_sha256};

    #[test]
    fn ulid_is_a_sortable_crockford_identifier() {
        let id = new_ulid().expect("generate ULID");
        assert_eq!(id.len(), 26);
        assert!(id
            .bytes()
            .all(|byte| b"0123456789ABCDEFGHJKMNPQRSTVWXYZ".contains(&byte)));
    }

    #[test]
    fn signing_vector_is_stable_across_crates() {
        let request = RequestEnvelope {
            schema: "exec.request/1",
            id: "01J7QA8Z9K2M4P6R8T0V2W4X6Y".into(),
            run: "run-1".into(),
            worker: "worker-1".into(),
            generation: 2,
            op: "orchestration_stop_worker".into(),
            args: serde_json::json!({
                "worker_id": "worker-1",
                "nested": { "z": true, "a": 1 },
            }),
            created_at: "2026-09-21T17:08:20.000Z".into(),
            nonce: "9f2c1a7e4b".into(),
            sig: String::new(),
        };
        let key = derive_signing_key("capability", "run-1", "worker-1", 2);
        assert_eq!(
            base64::engine::general_purpose::URL_SAFE_NO_PAD
                .encode(hmac_sha256(key.as_ref(), &canonical_bytes(&request))),
            "og_qLbHYYCo3nPuxcE0YAt2LzFbLlDdCOth2UdyWF10"
        );
    }
}
