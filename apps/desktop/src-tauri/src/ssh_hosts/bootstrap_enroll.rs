//! Cloud enrollment pairing, revocation, and remote capability inspection for SSH runners.

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use exec_daemon::client::DaemonClient;
use exec_domain::cloud_api::CloudApiClient;
use exec_domain::reliability::ServiceError;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use super::bootstrap_install::RunnerStatusOutput;
use super::catalog::StoredSshHost;
use super::ssh_route::SshRoute;
use super::transport::{random_hex_16, run_ssh_command};
use super::types::{SshHostCapabilities, SshHostState};

const CLAIM_TIMEOUT: Duration = Duration::from_secs(20);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CreateEnrollmentBody<'a> {
    host_id: &'a str,
    runner_instance_id: &'a str,
    public_key: &'a str,
    bootstrap_challenge: &'a str,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateEnrollmentReply {
    enrollment_id: String,
    claim_code: String,
}

pub(super) async fn maybe_enroll_runner(
    app: &AppHandle,
    transition_epoch: u64,
    user_id: &str,
    host: &StoredSshHost,
    route: &SshRoute,
    known_hosts_path: &Path,
    status: &RunnerStatusOutput,
) -> Result<Option<String>, ServiceError> {
    if status.enrolled && status.user_id.as_deref() == Some(user_id) {
        return Ok(status.enrollment_id.clone());
    }
    if app.try_state::<Arc<CloudApiClient>>().is_none() {
        return Ok(status.enrollment_id.clone());
    }
    let data_root = app.path().app_data_dir().ok();
    let Some(api_url) = enrollment_api_url_if_remote(
        &exec_domain::cloud_api::oss_endpoint::resolve_effective_api_base_url(data_root.as_deref()),
    ) else {
        tracing::info!(target: "ssh-hosts", "skipping cloud runner enrollment for loopback api");
        return Ok(None);
    };
    let challenge = random_hex_16()?;
    let req = crate::cloud_api::Request::post(
        &["v1", "hosts", "enrollments"],
        CreateEnrollmentBody {
            host_id: &host.id,
            runner_instance_id: &status.runner_instance_id,
            public_key: &status.public_key,
            bootstrap_challenge: &challenge,
        },
    )?;
    let reply: CreateEnrollmentReply =
        crate::cloud_api::send_scoped(app, transition_epoch, req).await?;
    let mut claim_stdin = reply.claim_code.into_bytes();
    claim_stdin.push(b'\n');
    let (code, _) = run_ssh_command(
        route,
        known_hosts_path,
        &[
            "~/.local/share/exec/runner/current/bin/execd",
            "runner",
            "claim",
            "--data-root",
            "~/.local/share/exec/data",
            "--api-url",
            &api_url,
            "--enrollment-id",
            &reply.enrollment_id,
            "--host-id",
            &host.id,
            "--claim-code-stdin",
        ],
        Some(&claim_stdin),
        CLAIM_TIMEOUT,
    )
    .await?;
    if code != 0 {
        return Err(ServiceError::new(
            "runner_enrollment_failed",
            "Could not complete runner enrollment for this SSH host.",
            true,
        ));
    }
    Ok(Some(reply.enrollment_id))
}

pub(super) fn inspect_remote_capabilities(
    client: &DaemonClient,
    stored: &StoredSshHost,
) -> (Option<String>, SshHostCapabilities) {
    let _ = client.call(
        "orchestration_install_skills",
        serde_json::json!({}),
        "ssh-skills",
        5_000,
    );
    let default_dir = client
        .call(
            "get_repository_defaults",
            serde_json::json!({}),
            "ssh-defaults",
            5_000,
        )
        .ok()
        .and_then(|v| v.get("repositoriesRoot")?.as_str().map(str::to_owned));
    let mut caps = SshHostCapabilities {
        sandbox_available: false,
        sandbox_profile: Some(exec_domain::loops::settings::DEFAULT_SANDBOX_PROFILE.to_owned()),
        computer_use_opt_in: stored.capabilities.computer_use_opt_in,
        computer_use_consent_confirmed: stored.capabilities.computer_use_consent_confirmed,
        computer_use_ready: false,
        browser_ready: false,
        studio_ready: false,
        media_ready: false,
    };
    let arg = serde_json::json!({ "kind": "summary" });
    if let Ok(state) = client.call("remote_tool_state", arg, "ssh-caps", 5_000) {
        let b = |k: &str| state.get(k).and_then(|v| v.as_bool()).unwrap_or(false);
        caps.sandbox_available = b("sandboxAvailable");
        caps.browser_ready = b("browserReady");
        caps.studio_ready = b("studioReady");
        caps.media_ready = b("mediaReady");
        caps.computer_use_ready = b("computerUseReady");
    }
    (default_dir, caps)
}

pub(super) fn classify_failure(err: &ServiceError) -> (SshHostState, &'static str) {
    match err.code.as_str() {
        "incompatible_version" => (SshHostState::IncompatibleVersion, "incompatible"),
        "runner_revoked" => (SshHostState::RunnerRevoked, "revoked"),
        "runner_identity_mismatch" => (SshHostState::RunnerIdentityChanged, "failed"),
        "fingerprint_changed" | "fingerprint_mismatch" => {
            (SshHostState::FingerprintChanged, "fingerprint_mismatch")
        }
        "ssh_auth_failed" => (SshHostState::Disconnected, "auth_failed"),
        "ssh_unreachable" => (SshHostState::Disconnected, "unreachable"),
        _ => (SshHostState::Disconnected, "failed"),
    }
}

pub(super) fn record_metric(outcome: &'static str) {
    exec_runtime_metrics::inc(
        exec_runtime_metrics::SSH_CONNECTIONS_TOTAL,
        &[("outcome", outcome)],
    );
}

fn is_loopback_api_url(raw_url: &str) -> bool {
    let Ok(parsed) = reqwest::Url::parse(raw_url.trim()) else {
        return false;
    };
    match parsed.host_str() {
        Some(h) if h.eq_ignore_ascii_case("localhost") => true,
        Some(h) => h
            .trim_start_matches('[')
            .trim_end_matches(']')
            .parse::<std::net::IpAddr>()
            .is_ok_and(|ip| ip.is_loopback()),
        None => false,
    }
}

fn enrollment_api_url_if_remote(effective_url: &str) -> Option<String> {
    let trimmed = effective_url.trim();
    if trimmed.is_empty() || is_loopback_api_url(trimmed) {
        None
    } else {
        Some(trimmed.to_owned())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn skips_remote_runner_enrollment_for_loopback_api_urls() {
        for loopback in [
            "http://127.0.0.1:8080",
            "http://127.0.0.1:54321",
            "http://localhost:8080",
            "http://LOCALHOST:9000",
            "http://[::1]:8080",
        ] {
            assert!(
                is_loopback_api_url(loopback),
                "expected loopback: {loopback}"
            );
            assert_eq!(enrollment_api_url_if_remote(loopback), None);
        }
        assert_eq!(
            enrollment_api_url_if_remote("https://api.exec.com"),
            Some("https://api.exec.com".to_owned())
        );
    }
}
