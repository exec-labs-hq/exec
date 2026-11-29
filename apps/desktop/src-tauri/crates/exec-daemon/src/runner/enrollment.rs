//! Persisted runner enrollment and Ed25519 PoP claim/renewal HTTP calls against Go API.

use std::path::Path;
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::runner::identity::RunnerIdentity;
const MAX_REVOCATION_RESPONSE_BYTES: usize = 4096;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PersistedEnrollment {
    pub enrollment_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub host_id: Option<String>,
    pub user_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub organization_id: Option<String>,
    #[serde(default)]
    pub identity_generation: i64,
    #[serde(default)]
    pub enrollment_generation: u64,
    pub api_base_url: String,
    pub lease_token: String,
    pub lease_expires_at_ms: i64,
    pub revoked: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ChallengeResponse {
    challenge_id: String,
    nonce: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LeaseResponse {
    enrollment_id: String,
    user_id: String,
    organization_id: Option<String>,
    identity_generation: i64,
    lease_token: String,
    expires_at_ms: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RenewError {
    Revoked,
    Transient,
}

pub(crate) fn validate_api_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim().trim_end_matches('/');
    let parsed = reqwest::Url::parse(trimmed).map_err(|_| "invalid_api_url".to_string())?;
    let loopback = matches!(parsed.host_str(), Some("localhost" | "127.0.0.1" | "::1"));
    if parsed.scheme() != "https" && !(parsed.scheme() == "http" && loopback) {
        return Err("insecure_api_url".to_string());
    }
    Ok(trimmed.to_owned())
}

fn http_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(15))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "http_client_unavailable".to_string())
}

pub async fn claim_enrollment(
    data_root: &Path,
    api_base_url: &str,
    enrollment_id: &str,
    host_id: Option<&str>,
    claim_code: &str,
) -> Result<PersistedEnrollment, String> {
    let base = validate_api_url(api_base_url)?;
    let (enr_id, code) = (enrollment_id.trim(), claim_code.trim());
    if enr_id.is_empty() || code.is_empty() {
        return Err("invalid_claim_input".into());
    }
    let identity = RunnerIdentity::load_or_create(data_root)?;
    let client = http_client()?;
    let ch = request_challenge(
        &client,
        &base,
        enr_id,
        identity.runner_instance_id(),
        "claim",
    )
    .await
    .map_err(|_| "runner_challenge_failed".to_string())?;
    let sig = identity.sign_pop("claim", enr_id, &ch.nonce);
    let body = serde_json::json!({
        "enrollmentId": enr_id,
        "runnerInstanceId": identity.runner_instance_id(),
        "claimCode": code,
        "challengeId": ch.challenge_id,
        "signature": sig,
    });
    let lease = post_with_legacy_fallback(
        &client,
        &base,
        "/v1/runner/claim",
        "/v1/runner/enrollments/claim",
        &body,
    )
    .await
    .map_err(|_| "runner_claim_rejected".to_string())?;
    let record = PersistedEnrollment {
        enrollment_id: lease.enrollment_id,
        host_id: host_id
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned),
        user_id: lease.user_id.clone(),
        organization_id: lease.organization_id,
        identity_generation: lease.identity_generation,
        enrollment_generation: 0,
        api_base_url: base,
        lease_token: lease.lease_token,
        lease_expires_at_ms: lease.expires_at_ms,
        revoked: false,
    };
    let record = record.commit_claim(data_root)?;
    tracing::info!(target: "runner", enrollment_id = %record.enrollment_id, "runner enrollment claimed");
    Ok(record)
}

pub async fn renew_enrollment(
    identity: &RunnerIdentity,
    current: &PersistedEnrollment,
) -> Result<PersistedEnrollment, RenewError> {
    let base = validate_api_url(&current.api_base_url).map_err(|_| RenewError::Transient)?;
    let client = http_client().map_err(|_| RenewError::Transient)?;
    let ch = request_challenge(
        &client,
        &base,
        &current.enrollment_id,
        identity.runner_instance_id(),
        "renew",
    )
    .await?;
    let sig = identity.sign_pop("renew", &current.enrollment_id, &ch.nonce);
    let body = serde_json::json!({
        "enrollmentId": current.enrollment_id,
        "runnerInstanceId": identity.runner_instance_id(),
        "challengeId": ch.challenge_id,
        "signature": sig,
    });
    let lease = post_with_legacy_fallback(
        &client,
        &base,
        "/v1/runner/renew",
        "/v1/runner/enrollments/renew",
        &body,
    )
    .await?;
    let mut updated = current.clone();
    if lease.enrollment_id != current.enrollment_id || lease.user_id != current.user_id {
        tracing::warn!(target: "runner", code = "lease_identity_changed", "runner renewal identity did not match");
        return Err(RenewError::Transient);
    }
    updated.organization_id = lease.organization_id;
    updated.identity_generation = lease.identity_generation;
    updated.lease_token = lease.lease_token;
    updated.lease_expires_at_ms = lease.expires_at_ms;
    updated.revoked = false;
    Ok(updated)
}

async fn request_challenge(
    client: &reqwest::Client,
    base: &str,
    enrollment_id: &str,
    runner_instance_id: &str,
    purpose: &str,
) -> Result<ChallengeResponse, RenewError> {
    let resp = client
        .post(format!("{base}/v1/runner/challenges"))
        .json(&serde_json::json!({
            "enrollmentId": enrollment_id,
            "runnerInstanceId": runner_instance_id,
            "purpose": purpose,
        }))
        .send()
        .await
        .map_err(|_| RenewError::Transient)?;
    classify_json(resp).await
}

async fn post_with_legacy_fallback(
    client: &reqwest::Client,
    base: &str,
    primary: &str,
    fallback: &str,
    body: &serde_json::Value,
) -> Result<LeaseResponse, RenewError> {
    let resp = client
        .post(format!("{base}{primary}"))
        .json(body)
        .send()
        .await
        .map_err(|_| RenewError::Transient)?;
    let is_plain_404 = resp.status() == reqwest::StatusCode::NOT_FOUND
        && !resp
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .is_some_and(|ct| ct.contains("json"));
    if is_plain_404 {
        let fb = client
            .post(format!("{base}{fallback}"))
            .json(body)
            .send()
            .await
            .map_err(|_| RenewError::Transient)?;
        return classify_json(fb).await;
    }
    classify_json(resp).await
}

async fn classify_json<T: serde::de::DeserializeOwned>(
    mut resp: reqwest::Response,
) -> Result<T, RenewError> {
    use reqwest::StatusCode;
    let status = resp.status();
    if status.is_success() {
        return resp.json::<T>().await.map_err(|_| RenewError::Transient);
    }
    if matches!(status, StatusCode::FORBIDDEN | StatusCode::CONFLICT)
        && explicit_revocation(&mut resp).await
    {
        return Err(RenewError::Revoked);
    }
    tracing::debug!(target: "runner", status = status.as_u16(), "runner lease service returned a retryable response");
    Err(RenewError::Transient)
}

async fn explicit_revocation(resp: &mut reqwest::Response) -> bool {
    if resp
        .content_length()
        .is_some_and(|n| n > MAX_REVOCATION_RESPONSE_BYTES as u64)
    {
        return false;
    }
    let mut body = Vec::new();
    loop {
        match resp.chunk().await {
            Ok(Some(chunk)) if chunk.len() <= MAX_REVOCATION_RESPONSE_BYTES - body.len() => {
                body.extend_from_slice(&chunk);
            }
            Ok(None) => break,
            _ => return false,
        }
    }
    serde_json::from_slice::<serde_json::Value>(&body).is_ok_and(|value| {
        value
            .pointer("/error/code")
            .and_then(serde_json::Value::as_str)
            == Some("runner_revoked")
            || value.get("revoked").and_then(serde_json::Value::as_bool) == Some(true)
    })
}
