//! Ed25519 runner proof-of-possession handshake and `DaemonClient` stream attachment.

use std::io::{BufRead, BufReader, Read};
use std::path::Path;

use base64::engine::general_purpose::{STANDARD, STANDARD_NO_PAD};
use base64::Engine as _;
use exec_daemon::client::{ConnectionOptions, DaemonClient};
use exec_daemon::wire::WirePrincipal;
use exec_domain::reliability::ServiceError;
use exec_protocol::EXEC_PROTOCOL_VERSION;
use ring::signature::{UnparsedPublicKey, ED25519};
use serde::Deserialize;

use super::catalog::StoredSshHost;
use super::ssh_route::SshRoute;
use super::transport::{random_hex_16, ssh_failed};
use super::transport_process::SshGreetingProcess;

const MAX_READY_LINE_BYTES: usize = 16 * 1024;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SshReadyBanner {
    #[serde(rename = "type", alias = "t")]
    pub frame_type: String,
    pub protocol_version: u32,
    pub runner_instance_id: String,
    pub public_key: String,
    #[serde(default)]
    pub version: Option<String>,
    #[serde(default)]
    pub exec_version: Option<String>,
    #[serde(default)]
    pub signature: Option<String>,
    pub channel_token: String,
}

pub fn verify_ssh_ready_banner(
    banner: &SshReadyBanner,
    nonce: &str,
    expected_runner_id: Option<&str>,
    pinned_public_key: Option<&str>,
) -> Result<(), ServiceError> {
    if banner.frame_type != "exec_ssh_ready" || banner.channel_token.trim().is_empty() {
        return Err(ServiceError::new(
            "ssh_handshake_failed",
            "The remote Exec runner returned an unexpected startup greeting.",
            true,
        ));
    }
    if banner.protocol_version != EXEC_PROTOCOL_VERSION {
        return Err(ServiceError::new(
            "incompatible_version",
            "Update Exec or the runner on this SSH host so both versions match.",
            false,
        ));
    }
    let pubkey_bytes = decode_b64(&banner.public_key)?;
    if pubkey_bytes.len() != 32 {
        return Err(runner_unverified());
    }
    let sig_b64 = banner.signature.as_deref().ok_or_else(runner_unverified)?;
    let sig_bytes = decode_b64(sig_b64)?;
    let message = format!("exec-ssh-hello-v1:{}:{nonce}", banner.runner_instance_id);
    UnparsedPublicKey::new(&ED25519, &pubkey_bytes)
        .verify(message.as_bytes(), &sig_bytes)
        .map_err(|_| runner_unverified())?;

    // Only a correctly signed, different identity can offer explicit replacement.
    if expected_runner_id.is_some_and(|expected| expected != banner.runner_instance_id) {
        return Err(runner_mismatch());
    }
    if let Some(pinned) = pinned_public_key {
        if decode_b64(pinned)? != pubkey_bytes {
            return Err(runner_mismatch());
        }
    }
    Ok(())
}

pub(super) fn open_ssh_stdio_client(
    route: &SshRoute,
    host: &StoredSshHost,
    known_hosts_path: &Path,
    principal: Option<WirePrincipal>,
    session_epoch: u64,
) -> Result<(DaemonClient, SshReadyBanner), ServiceError> {
    let (process, reader, banner) = read_verified_greeting(route, host, known_hosts_path, true)?;
    let options = ConnectionOptions {
        principal,
        session_epoch,
        credential_responder: None,
        shell_effect_responder: None,
        tool_provider: None,
    };
    let client = process.authenticate(reader, &banner.channel_token, options)?;
    client
        .subscribe("ssh-host-core")
        .map_err(|_| ssh_failed())?;
    Ok((client, banner))
}

pub(super) fn verify_pinned_runner(
    route: &SshRoute,
    host: &StoredSshHost,
    verified_candidate_hosts: &Path,
) -> Result<(), ServiceError> {
    if host.runner_instance_id.is_none() || host.runner_public_key.is_none() {
        return Err(runner_unverified());
    }
    let (process, _, _) = read_verified_greeting(route, host, verified_candidate_hosts, false)?;
    process.terminate();
    Ok(())
}

fn read_verified_greeting(
    route: &SshRoute,
    host: &StoredSshHost,
    known_hosts: &Path,
    bind_owner: bool,
) -> Result<
    (
        SshGreetingProcess,
        BufReader<std::process::ChildStdout>,
        SshReadyBanner,
    ),
    ServiceError,
> {
    let nonce = random_hex_16()?;
    let mut remote_args = vec![
        "~/.local/share/exec/runner/current/bin/execd",
        "ssh-stdio",
        "--data-root",
        "~/.local/share/exec/data",
        "--nonce",
        &nonce,
    ];
    if bind_owner {
        remote_args.extend(["--bind-owner", &host.owner_user_id]);
    }
    let args = route.live_args(known_hosts, &remote_args)?;
    let (process, mut reader) = SshGreetingProcess::spawn(&args)?;
    let result = (|| {
        let mut ready_line = Vec::new();
        (&mut reader)
            .take(MAX_READY_LINE_BYTES as u64)
            .read_until(b'\n', &mut ready_line)
            .map_err(|_| ssh_auth_or_unreachable())?;
        if ready_line.last().copied() != Some(b'\n') {
            return Err(ssh_auth_or_unreachable());
        }
        let banner: SshReadyBanner =
            serde_json::from_slice(&ready_line).map_err(|_| ssh_auth_or_unreachable())?;
        verify_ssh_ready_banner(
            &banner,
            &nonce,
            host.runner_instance_id.as_deref(),
            host.runner_public_key.as_deref(),
        )?;
        Ok(banner)
    })();
    match result {
        Ok(banner) => Ok((process, reader, banner)),
        Err(error) => {
            process.terminate();
            Err(error)
        }
    }
}

fn decode_b64(input: &str) -> Result<Vec<u8>, ServiceError> {
    STANDARD
        .decode(input.trim())
        .or_else(|_| STANDARD_NO_PAD.decode(input.trim()))
        .map_err(|_| runner_unverified())
}

fn runner_mismatch() -> ServiceError {
    ServiceError::new(
        "runner_identity_mismatch",
        "This SSH host is running a different Exec runner. Replace the host to continue.",
        false,
    )
}

fn runner_unverified() -> ServiceError {
    ServiceError::new(
        "runner_identity_unverified",
        "Could not verify the remote Exec runner's cryptographic identity.",
        false,
    )
}

fn ssh_auth_or_unreachable() -> ServiceError {
    ServiceError::new(
        "ssh_auth_failed",
        "SSH authentication failed or the remote Exec runner is not ready.",
        true,
    )
}
