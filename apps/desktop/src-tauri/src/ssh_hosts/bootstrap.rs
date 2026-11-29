//! SSH host setup and reconnect under the native account and host generation fences.

use std::sync::Arc;
use std::time::Duration;

use exec_domain::reliability::ServiceError;

use super::bootstrap_enroll::{
    classify_failure, inspect_remote_capabilities, maybe_enroll_runner, record_metric,
};
use super::bootstrap_install::ensure_remote_runner;
use super::bootstrap_key::{verify_status_identity, StagedHostKey};
use super::endpoint::validate_endpoint_fields;
use super::known_hosts::probe_ssh_route;
use super::router::SshHostRouter;
use super::router_session::{stale_connection, ConnectionStamp};
use super::ssh_route::SshRoute;
use super::transport::open_ssh_stdio_client;
use super::types::{
    KnownHostStatus, SshHostConnectInput, SshHostProbeInput, SshHostState, SshHostsSnapshot,
};

const RECONNECT_BACKOFF_MS: [u64; 4] = [600, 1_800, 4_500, 9_000];

pub async fn connect_ssh_host(
    router: &Arc<SshHostRouter>,
    input: SshHostConnectInput,
    expected_auth_epoch: u64,
) -> Result<SshHostsSnapshot, ServiceError> {
    let (user_id, principal, auth_epoch) = router.require_signed_in()?;
    if auth_epoch != expected_auth_epoch {
        return Err(stale_connection());
    }
    let validated = validate_endpoint_fields(
        &input.hostname,
        &input.username,
        input.port,
        input.auth_method,
        input.ssh_config_alias.as_deref(),
    )?;
    let (mut attempt, existing) = match &input.host_id {
        Some(id) => {
            let (stamp, stored) = router.reserve_connection(&user_id, auth_epoch, || {
                let stored = router.catalog().get_for_user(&user_id, id)?;
                Ok((id.clone(), stored))
            })?;
            (Some(stamp), Some(stored))
        }
        None => (None, None),
    };

    let result = async {
        let probe_in = SshHostProbeInput {
            hostname: input.hostname.clone(),
            username: input.username.clone(),
            port: input.port,
            auth_method: input.auth_method,
            identity_file: input.identity_file.clone(),
            ssh_config_alias: input.ssh_config_alias.clone(),
        };
        let known_hosts = router.catalog().known_hosts_path();
        let home_root = router.catalog().home_root().to_path_buf();
        let route = Arc::new(
            SshRoute::resolve(
                validated,
                input.auth_method,
                input.identity_file.as_deref(),
                &home_root,
                &known_hosts,
            )
            .await?,
        );
        let check_current = |stamp: Option<&ConnectionStamp>| match stamp {
            Some(stamp) => router.with_attempt(stamp, |_| Ok(())),
            None => router.commit_for_account(&user_id, auth_epoch, || Ok(())),
        };
        check_current(attempt.as_ref())?;
        let (probe, parsed_key) = probe_ssh_route(
            &probe_in,
            &route,
            &known_hosts,
            existing.as_ref().and_then(|h| h.fingerprint.as_deref()),
        )
        .await?;
        check_current(attempt.as_ref())?;
        if probe.known_host_status == KnownHostStatus::Changed && !input.accept_fingerprint_change {
            return Err(ServiceError::new(
                "fingerprint_changed",
                "This host's SSH key changed. Verify the new fingerprint before reconnecting.",
                false,
            ));
        }
        if probe.fingerprint != input.expected_fingerprint.trim() {
            return Err(ServiceError::new(
                "fingerprint_mismatch",
                "The server's SSH fingerprint did not match the expected fingerprint.",
                false,
            ));
        }

        let candidate = StagedHostKey::new(&route.endpoint, &parsed_key)?;
        let (stamp, stored) = match (&attempt, existing) {
            (Some(stamp), Some(stored)) => {
                router.with_attempt(stamp, |_| Ok(()))?;
                (stamp.clone(), stored)
            }
            _ => {
                let (stamp, stored) = router.reserve_connection(&user_id, auth_epoch, || {
                    let (_, stored) = router.catalog().upsert_for_connect(
                        &user_id,
                        &input,
                        &route.endpoint,
                        chrono::Utc::now().timestamp_millis(),
                    )?;
                    Ok((stored.id.clone(), stored))
                })?;
                attempt = Some(stamp.clone());
                (stamp, stored)
            }
        };
        let stamp = &stamp;
        candidate.verify_rotation(&route, &stored).await?;
        router.with_attempt(stamp, |_| Ok(()))?;
        let status = ensure_remote_runner(router.app(), &route, candidate.path()).await?;
        router.with_attempt(stamp, |_| Ok(()))?;

        let mut connection = candidate
            .open_client(&route, &stored, principal.clone(), auth_epoch)
            .await?;
        router.with_attempt(stamp, |_| Ok(()))?;
        verify_status_identity(&status, &connection.1)?;
        let enrollment_id = if stored.enrollment_id.is_some() {
            stored.enrollment_id.clone()
        } else {
            maybe_enroll_runner(
                router.app(),
                auth_epoch,
                &user_id,
                &stored,
                &route,
                candidate.path(),
                &status,
            )
            .await?
        };
        router.with_attempt(stamp, |_| Ok(()))?;
        if !status.enrolled && enrollment_id.is_some() && stored.enrollment_id.is_none() {
            // Admission after a new claim lets the runner adopt its persisted enrollment.
            connection.0.close();
            connection = candidate
                .open_client(&route, &stored, principal, auth_epoch)
                .await?;
            router.with_attempt(stamp, |_| Ok(()))?;
            verify_status_identity(&status, &connection.1)?;
        }
        let (client, banner) = connection;
        let client = Arc::new(client);
        let (default_dir, caps) = inspect_remote_capabilities(&client, &stored);
        let connected_at = chrono::Utc::now().timestamp_millis();
        router.install_connected_client(stamp, client.clone(), || {
            candidate.commit(&known_hosts, || {
                if input.host_id.is_some() {
                    router.catalog().upsert_for_connect(
                        &user_id,
                        &input,
                        &route.endpoint,
                        connected_at,
                    )?;
                }
                router
                    .catalog()
                    .mutate_for_user(&user_id, &stored.id, None, |h| {
                        h.fingerprint = Some(probe.fingerprint.clone());
                        h.fingerprint_algorithm = Some(probe.algorithm.clone());
                        h.host_public_key_line = Some(format!(
                            "{} {}",
                            parsed_key.algorithm, parsed_key.base64_key
                        ));
                        h.runner_instance_id
                            .get_or_insert(banner.runner_instance_id);
                        h.runner_public_key.get_or_insert(banner.public_key);
                        h.runner_version =
                            banner.exec_version.or(banner.version).or(status.version);
                        if enrollment_id.is_some() {
                            h.enrollment_id = enrollment_id;
                        }
                        if let Some(dir) = default_dir {
                            h.default_projects_dir = Some(dir);
                        }
                        h.capabilities = caps;
                        h.last_connected_at_ms = Some(connected_at);
                        h.updated_at_ms = connected_at;
                        Ok(())
                    })?;
                Ok(())
            })
        })?;
        router.warm_host_caches_in_background(stamp.clone(), client);
        let snapshot = router.snapshot_for_epoch(&user_id, auth_epoch)?;
        router.with_connected(stamp, || Ok(snapshot))
    }
    .await;

    match &result {
        Ok(_) => record_metric("connected"),
        Err(error) => {
            let (state, metric) = classify_failure(error);
            if let Some(stamp) = &attempt {
                if router.finish_failed_attempt(stamp, state, error.message.clone()) {
                    record_metric(metric);
                }
            } else {
                record_metric(metric);
            }
        }
    }
    result
}

pub(super) fn spawn_bounded_reconnect(router: Arc<SshHostRouter>, attempt: ConnectionStamp) {
    tauri::async_runtime::spawn(async move {
        for (index, base_ms) in RECONNECT_BACKOFF_MS.into_iter().enumerate() {
            let jitter_ms = ((index as u64 + 1) * 73) % 250;
            tokio::time::sleep(Duration::from_millis(base_ms + jitter_ms)).await;
            let Ok((active_user, principal, auth_epoch)) = router.require_signed_in() else {
                return;
            };
            if active_user != attempt.user_id || auth_epoch != attempt.auth_epoch {
                return;
            }
            let Ok(stored) = router.with_attempt(&attempt, |slot| {
                if slot.state != SshHostState::Reconnecting {
                    return Err(stale_connection());
                }
                router
                    .catalog()
                    .get_for_user(&attempt.user_id, &attempt.host_id)
            }) else {
                return;
            };
            let known_hosts = router.catalog().known_hosts_path();
            let home_root = router.catalog().home_root().to_path_buf();
            let Ok(route) = SshRoute::from_stored(&stored, &home_root, &known_hosts).await else {
                continue;
            };
            if router.with_attempt(&attempt, |_| Ok(())).is_err() {
                return;
            }
            let result = tauri::async_runtime::spawn_blocking(move || {
                open_ssh_stdio_client(&route, &stored, &known_hosts, Some(principal), auth_epoch)
            })
            .await;
            if let Ok(Ok((client, _banner))) = result {
                let client = Arc::new(client);
                match router.install_connected_client(&attempt, client.clone(), || Ok(())) {
                    Ok(()) => {
                        router.warm_host_caches_in_background(attempt.clone(), client);
                        record_metric("reconnected");
                        return;
                    }
                    Err(error) if error.code == "computer_consent_unconfirmed" => continue,
                    Err(_) => return,
                }
            }
        }
        if router.finish_failed_attempt(
            &attempt,
            SshHostState::Disconnected,
            "Connection lost. Reconnect when the host is reachable.".into(),
        ) {
            record_metric("unreachable");
        }
    });
}
