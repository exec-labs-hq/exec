//! Tauri shell commands for SSH host management, directory browsing, and host-scoped invoke.

use std::sync::Arc;

use exec_domain::reliability::ServiceError;
use serde_json::Value;
use tauri::State;

use super::bootstrap::connect_ssh_host;
use super::known_hosts::probe_host_key;
use super::qualify::parse_remote_path;
use super::replacement::retire_replaced_host;
use super::revocations::{forget_local, revoke_host_confirmed, schedule_revocations};
use super::router::SshHostRouter;
use super::ssh_config::load_ssh_config_entries;
use super::types::{
    default_ssh_port, HostBrowseResult, SshAuthMethod, SshHostConnectInput, SshHostProbeInput,
    SshHostProbeResult, SshHostUpdateInput, SshHostsConfigListResponse, SshHostsSnapshot,
};

#[tauri::command(rename_all = "snake_case")]
pub async fn ssh_hosts_list(
    router: State<'_, Arc<SshHostRouter>>,
) -> Result<SshHostsSnapshot, ServiceError> {
    let (user_id, _, epoch) = router.require_signed_in()?;
    let snapshot = router.snapshot_for_epoch(&user_id, epoch)?;
    schedule_revocations(router.inner(), user_id, epoch);
    Ok(snapshot)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn ssh_hosts_config_list(
    router: State<'_, Arc<SshHostRouter>>,
) -> Result<SshHostsConfigListResponse, ServiceError> {
    let _ = router.require_signed_in()?;
    let home_root = router.catalog().home_root().to_path_buf();
    let entries = tauri::async_runtime::spawn_blocking(move || load_ssh_config_entries(&home_root))
        .await
        .map_err(|_| ServiceError::internal())?;
    Ok(SshHostsConfigListResponse { entries })
}

#[tauri::command(rename_all = "snake_case")]
pub async fn ssh_hosts_probe(
    router: State<'_, Arc<SshHostRouter>>,
    hostname: String,
    username: String,
    port: Option<u16>,
    auth_method: SshAuthMethod,
    identity_file: Option<String>,
    ssh_config_alias: Option<String>,
) -> Result<SshHostProbeResult, ServiceError> {
    let (user_id, _, _) = router.require_signed_in()?;
    let port = port.unwrap_or_else(default_ssh_port);
    let input = SshHostProbeInput {
        hostname,
        username,
        port,
        auth_method,
        identity_file,
        ssh_config_alias,
    };
    let pinned = router
        .catalog()
        .list_for_user(&user_id)?
        .1
        .into_iter()
        .find(|h| {
            h.hostname.eq_ignore_ascii_case(input.hostname.trim())
                && h.port == port
                && h.username == input.username.trim()
        })
        .and_then(|h| h.fingerprint);
    let (probe, _) = probe_host_key(
        &input,
        router.catalog().home_root(),
        &router.catalog().known_hosts_path(),
        pinned.as_deref(),
    )
    .await?;
    Ok(probe)
}

#[allow(clippy::too_many_arguments)]
#[tauri::command(rename_all = "snake_case")]
pub async fn ssh_hosts_connect(
    router: State<'_, Arc<SshHostRouter>>,
    host_id: Option<String>,
    label: String,
    hostname: String,
    username: String,
    port: Option<u16>,
    auth_method: SshAuthMethod,
    expected_fingerprint: String,
    accept_fingerprint_change: Option<bool>,
    identity_file: Option<String>,
    ssh_config_alias: Option<String>,
    replace_confirmed: Option<bool>,
) -> Result<SshHostsSnapshot, ServiceError> {
    let router = router.inner().clone();
    let (user_id, _, epoch) = router.require_signed_in()?;
    let mut input = SshHostConnectInput {
        host_id,
        label,
        hostname,
        username,
        port: port.unwrap_or_else(default_ssh_port),
        auth_method,
        expected_fingerprint,
        accept_fingerprint_change: accept_fingerprint_change.unwrap_or(false),
        identity_file,
        ssh_config_alias,
    };
    if replace_confirmed.unwrap_or(false) {
        retire_replaced_host(&router, &user_id, epoch, &mut input).await?;
    }
    connect_ssh_host(&router, input, epoch).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn ssh_hosts_update(
    router: State<'_, Arc<SshHostRouter>>,
    host_id: String,
    expected_revision: Option<u64>,
    label: Option<String>,
    computer_use_opt_in: Option<bool>,
) -> Result<SshHostsSnapshot, ServiceError> {
    let (user_id, _, auth_epoch) = router.require_signed_in()?;
    let router = router.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        router.update_host_settings(
            &user_id,
            auth_epoch,
            &SshHostUpdateInput {
                host_id,
                expected_revision,
                label,
                computer_use_opt_in,
            },
        )?;
        router.snapshot_for_epoch(&user_id, auth_epoch)
    })
    .await
    .map_err(|_| ServiceError::internal())?
}

#[tauri::command(rename_all = "snake_case")]
pub async fn ssh_hosts_disconnect(
    router: State<'_, Arc<SshHostRouter>>,
    host_id: String,
) -> Result<SshHostsSnapshot, ServiceError> {
    let (user_id, _, _) = router.require_signed_in()?;
    router.disconnect_host(&user_id, &host_id)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn ssh_hosts_remove(
    router: State<'_, Arc<SshHostRouter>>,
    host_id: String,
    revoke_remote: Option<bool>,
    forget_locally: Option<bool>,
) -> Result<SshHostsSnapshot, ServiceError> {
    let (user_id, _, epoch) = router.require_signed_in()?;
    match (revoke_remote, forget_locally) {
        (Some(false), Some(true)) => forget_local(router.inner(), &user_id, epoch, &host_id)?,
        (Some(false), _) | (_, Some(true)) => {
            return Err(ServiceError::new(
                "confirm_local_forget",
                "Confirm forgetting this offline host on this Mac.",
                false,
            ))
        }
        _ => {
            if let Err(error) =
                revoke_host_confirmed(router.inner(), &user_id, epoch, &host_id).await
            {
                if error.code != "host_revocation_pending" {
                    return Err(error);
                }
            }
        }
    }
    router.snapshot_for_epoch(&user_id, epoch)
}

#[tauri::command(rename_all = "snake_case")]
pub async fn ssh_hosts_browse_dir(
    router: State<'_, Arc<SshHostRouter>>,
    host_id: String,
    path: Option<String>,
) -> Result<HostBrowseResult, ServiceError> {
    let router = router.inner().clone();
    let clean_path = path.and_then(|raw| {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return None;
        }
        if let Some((h, remote)) = parse_remote_path(trimmed) {
            return (h == host_id).then_some(remote);
        }
        Some(trimmed.to_owned())
    });
    let payload = match clean_path {
        Some(p) => serde_json::json!({ "path": p }),
        None => serde_json::json!({}),
    };
    let val = tauri::async_runtime::spawn_blocking(move || {
        router.route_unary(Some(&host_id), "browse_host_dir", payload)
    })
    .await
    .map_err(|_| ServiceError::internal())??;
    serde_json::from_value(val).map_err(|_| ServiceError::internal())
}

#[tauri::command(rename_all = "snake_case")]
pub async fn ssh_host_invoke(
    router: State<'_, Arc<SshHostRouter>>,
    host_id: String,
    operation: String,
    payload: Option<Value>,
) -> Result<Value, ServiceError> {
    let router = router.inner().clone();
    let body = payload.unwrap_or_else(|| serde_json::json!({}));
    tauri::async_runtime::spawn_blocking(move || {
        router.route_unary(Some(&host_id), &operation, body)
    })
    .await
    .map_err(|_| ServiceError::internal())?
}
