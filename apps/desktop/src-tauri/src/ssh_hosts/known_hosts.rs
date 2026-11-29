//! Parse pinned SSH keys and capture the presented key through the effective SSH route.

use std::fs;
use std::path::Path;

use base64::engine::general_purpose::{STANDARD, STANDARD_NO_PAD};
use base64::Engine as _;
use exec_domain::reliability::ServiceError;
use ring::hmac;
use sha2::{Digest, Sha256};

use super::catalog_validation::write_private_atomic;
use super::endpoint::validate_endpoint_fields;
use super::ssh_route::SshRoute;
use super::types::{KnownHostStatus, SshHostProbeInput, SshHostProbeResult};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedHostKey {
    pub algorithm: String,
    pub base64_key: String,
    pub fingerprint: String,
}

pub fn fingerprint_key_blob(
    algorithm: &str,
    base64_key: &str,
) -> Result<ParsedHostKey, ServiceError> {
    if !matches!(
        algorithm,
        "ssh-ed25519"
            | "ecdsa-sha2-nistp256"
            | "ecdsa-sha2-nistp384"
            | "ecdsa-sha2-nistp521"
            | "ssh-rsa"
            | "rsa-sha2-512"
            | "rsa-sha2-256"
    ) {
        return Err(ServiceError::new(
            "unsupported_ssh_key_type",
            "This host presented an unsupported SSH host key type.",
            false,
        ));
    }
    let decoded = STANDARD.decode(base64_key.trim()).map_err(|_| {
        ServiceError::new(
            "invalid_ssh_host_key",
            "Could not decode SSH host key.",
            false,
        )
    })?;
    Ok(ParsedHostKey {
        algorithm: algorithm.to_owned(),
        base64_key: base64_key.trim().to_owned(),
        fingerprint: format!(
            "SHA256:{}",
            STANDARD_NO_PAD.encode(Sha256::digest(&decoded))
        ),
    })
}

pub fn lookup_known_host(
    known_hosts_files: &[&Path],
    hostname: &str,
    port: u16,
) -> Option<ParsedHostKey> {
    let bracketed = format!("[{}]:{port}", hostname.to_ascii_lowercase());
    let plain = hostname.to_ascii_lowercase();
    let targets: Vec<&str> = if port == 22 {
        vec![bracketed.as_str(), plain.as_str()]
    } else {
        vec![bracketed.as_str()]
    };
    let mut best: Option<ParsedHostKey> = None;
    for path in known_hosts_files {
        let Ok(contents) = fs::read_to_string(path) else {
            continue;
        };
        for line in contents.lines().map(str::trim) {
            if line.is_empty() || line.starts_with(['#', '@']) {
                continue;
            }
            let mut parts = line.split_whitespace();
            let (Some(hosts_field), Some(alg), Some(b64)) =
                (parts.next(), parts.next(), parts.next())
            else {
                continue;
            };
            if targets.iter().any(|t| host_field_matches(hosts_field, t)) {
                if let Ok(parsed) = fingerprint_key_blob(alg, b64) {
                    if parsed.algorithm == "ssh-ed25519" {
                        return Some(parsed);
                    }
                    if best.is_none() {
                        best = Some(parsed);
                    }
                }
            }
        }
    }
    best
}

fn host_field_matches(hosts_field: &str, target: &str) -> bool {
    if let Some(rest) = hosts_field.strip_prefix("|1|") {
        let Some((salt_b64, mac_b64)) = rest.split_once('|') else {
            return false;
        };
        let (Ok(salt), Ok(expected_mac)) = (STANDARD.decode(salt_b64), STANDARD.decode(mac_b64))
        else {
            return false;
        };
        let key = hmac::Key::new(hmac::HMAC_SHA1_FOR_LEGACY_USE_ONLY, &salt);
        return hmac::sign(&key, target.as_bytes()).as_ref() == expected_mac.as_slice();
    }
    hosts_field
        .split(',')
        .any(|entry| !entry.starts_with('!') && entry.eq_ignore_ascii_case(target))
}

pub fn pin_known_host(
    app_known_hosts: &Path,
    hostname: &str,
    port: u16,
    key: &ParsedHostKey,
) -> Result<(), ServiceError> {
    let host_token = if port == 22 {
        hostname.to_ascii_lowercase()
    } else {
        format!("[{}]:{port}", hostname.to_ascii_lowercase())
    };
    let existing = fs::read_to_string(app_known_hosts).unwrap_or_default();
    let mut kept: Vec<String> = existing
        .lines()
        .filter(|line| {
            line.split_whitespace()
                .next()
                .is_some_and(|h| !h.eq_ignore_ascii_case(&host_token))
        })
        .map(str::to_owned)
        .collect();
    kept.push(format!("{host_token} {} {}", key.algorithm, key.base64_key));
    let mut out = kept.join("\n");
    out.push('\n');
    write_private_atomic(app_known_hosts, out.as_bytes())
}

pub async fn probe_host_key(
    input: &SshHostProbeInput,
    home_root: &Path,
    app_known_hosts: &Path,
    pinned_fingerprint: Option<&str>,
) -> Result<(SshHostProbeResult, ParsedHostKey), ServiceError> {
    let validated = validate_endpoint_fields(
        &input.hostname,
        &input.username,
        input.port,
        input.auth_method,
        input.ssh_config_alias.as_deref(),
    )?;
    let route = SshRoute::resolve(
        validated,
        input.auth_method,
        input.identity_file.as_deref(),
        home_root,
        app_known_hosts,
    )
    .await?;
    probe_ssh_route(input, &route, app_known_hosts, pinned_fingerprint).await
}

pub(super) async fn probe_ssh_route(
    input: &SshHostProbeInput,
    route: &SshRoute,
    app_known_hosts: &Path,
    pinned_fingerprint: Option<&str>,
) -> Result<(SshHostProbeResult, ParsedHostKey), ServiceError> {
    let endpoint = &route.endpoint;
    let previous = pinned_fingerprint.map(str::to_owned).or_else(|| {
        lookup_known_host(&[app_known_hosts], &endpoint.hostname, endpoint.port)
            .map(|key| key.fingerprint)
    });

    let capture = tempfile::NamedTempFile::new_in("/tmp").map_err(|_| unreachable_error())?;
    route.capture_host_key(capture.path()).await?;
    let scanned = lookup_known_host(&[capture.path()], &endpoint.hostname, endpoint.port)
        .ok_or_else(unreachable_error)?;
    let status = match previous.as_deref() {
        Some(prev) if prev == scanned.fingerprint => KnownHostStatus::Known,
        Some(_) => KnownHostStatus::Changed,
        None => KnownHostStatus::Unknown,
    };
    let previous_fingerprint = (status == KnownHostStatus::Changed)
        .then_some(previous)
        .flatten();
    Ok((
        SshHostProbeResult {
            hostname: input.hostname.trim().to_owned(),
            resolved_hostname: endpoint.hostname.clone(),
            port: endpoint.port,
            username: endpoint.username.clone(),
            fingerprint: scanned.fingerprint.clone(),
            algorithm: scanned.algorithm.clone(),
            known_host_status: status,
            previous_fingerprint,
        },
        scanned,
    ))
}

fn unreachable_error() -> ServiceError {
    ServiceError::new(
        "ssh_unreachable",
        "Could not reach the SSH server. Check the address, port, and network connection.",
        true,
    )
}
