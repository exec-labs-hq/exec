use base64::Engine;
use exec_domain::store::orchestration::WorkerLiveness;
use serde::Deserialize;

const REQUEST_SCHEMA: &str = "exec.request/1";
const STATUS_SCHEMA: &str = "exec.worker.status/1";

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub(super) struct RequestEnvelope {
    schema: String,
    pub(super) id: String,
    pub(super) run: String,
    pub(super) worker: String,
    pub(super) generation: i64,
    pub(super) op: String,
    pub(super) args: serde_json::Value,
    #[serde(rename = "createdAt")]
    created_at: String,
    nonce: String,
    sig: String,
}

impl RequestEnvelope {
    pub(super) fn parse(bytes: &[u8]) -> Result<Self, ()> {
        if bytes.len() > 256 * 1024 {
            return Err(());
        }
        let request = serde_json::from_slice::<Self>(bytes).map_err(|_| ())?;
        if request.schema != REQUEST_SCHEMA
            || !identifier(&request.id, 128)
            || !identifier(&request.run, 200)
            || !identifier(&request.worker, 200)
            || request.generation < 1
            || !identifier(&request.nonce, 128)
            || request.op.is_empty()
            || request.op.len() > 256
            || request.created_at.is_empty()
            || request.created_at.len() > 128
        {
            return Err(());
        }
        Ok(request)
    }

    pub(super) fn canonical_bytes(&self) -> Vec<u8> {
        crate::file_signing::canonical_request_bytes(
            &self.schema,
            &self.run,
            &self.worker,
            self.generation,
            &self.id,
            &self.op,
            &self.args,
            &self.created_at,
            &self.nonce,
        )
    }

    pub(super) fn signature(&self) -> Option<Vec<u8>> {
        base64::engine::general_purpose::URL_SAFE_NO_PAD
            .decode(&self.sig)
            .ok()
            .filter(|signature| signature.len() == 32)
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case", deny_unknown_fields)]
pub(super) struct StatusFile {
    schema: String,
    #[serde(rename = "workerId")]
    pub(super) worker_id: String,
    pub(super) generation: i64,
    #[allow(dead_code)]
    #[serde(rename = "updatedAt")]
    updated_at: String,
    state: String,
    pub(super) headline: String,
}

impl StatusFile {
    pub(super) fn parse(bytes: &[u8]) -> Option<Self> {
        if bytes.len() > 16 * 1024 {
            return None;
        }
        let status = serde_json::from_slice::<Self>(bytes).ok()?;
        (status.schema == STATUS_SCHEMA
            && identifier(&status.worker_id, 200)
            && status.generation > 0
            && !status.updated_at.is_empty()
            && status.updated_at.len() <= 128
            && !status.headline.trim().is_empty()
            && status.headline.chars().count() <= 240
            && WorkerLiveness::parse(&status.state).is_some())
        .then_some(status)
    }

    pub(super) fn liveness(&self) -> WorkerLiveness {
        WorkerLiveness::parse(&self.state).expect("validated status state")
    }
}

fn identifier(value: &str, limit: usize) -> bool {
    !value.is_empty()
        && value.len() <= limit
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
}

#[cfg(test)]
mod tests {
    use base64::Engine;

    use super::RequestEnvelope;

    #[test]
    fn canonical_bytes_match_the_execctl_signing_vector() {
        let request = RequestEnvelope::parse(
            br#"{"schema":"exec.request/1","id":"01J7QA8Z9K2M4P6R8T0V2W4X6Y","run":"run-1","worker":"worker-1","generation":2,"op":"orchestration_stop_worker","args":{"worker_id":"worker-1","nested":{"z":true,"a":1}},"createdAt":"2026-09-21T17:08:20.000Z","nonce":"9f2c1a7e4b","sig":"x"}"#,
        )
        .expect("valid request");
        let signature = crate::delegation::sign_file_request_for_test(
            "capability",
            "run-1",
            "worker-1",
            2,
            &request.canonical_bytes(),
        );
        assert_eq!(
            base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(signature),
            "og_qLbHYYCo3nPuxcE0YAt2LzFbLlDdCOth2UdyWF10"
        );
    }
}
