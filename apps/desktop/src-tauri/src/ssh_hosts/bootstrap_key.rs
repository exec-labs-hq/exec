//! Stage a candidate SSH pin until the authenticated runner has been verified.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use exec_daemon::client::DaemonClient;
use exec_daemon::wire::WirePrincipal;
use exec_domain::reliability::ServiceError;
use tempfile::TempDir;

use super::bootstrap_install::RunnerStatusOutput;
use super::catalog::StoredSshHost;
use super::catalog_validation::write_private_atomic;
use super::endpoint::ValidatedEndpoint;
use super::known_hosts::{pin_known_host, ParsedHostKey};
use super::ssh_route::SshRoute;
use super::transport_handshake::{open_ssh_stdio_client, verify_pinned_runner, SshReadyBanner};

pub(super) struct StagedHostKey {
    _directory: TempDir,
    path: PathBuf,
    endpoint: ValidatedEndpoint,
    key: ParsedHostKey,
}

impl StagedHostKey {
    pub(super) fn new(
        endpoint: &ValidatedEndpoint,
        key: &ParsedHostKey,
    ) -> Result<Self, ServiceError> {
        let directory = tempfile::tempdir_in("/tmp").map_err(|_| ServiceError::internal())?;
        let path = directory.path().join("known_hosts");
        pin_known_host(&path, &endpoint.hostname, endpoint.port, key)?;
        Ok(Self {
            _directory: directory,
            path,
            endpoint: endpoint.clone(),
            key: key.clone(),
        })
    }

    pub(super) fn path(&self) -> &Path {
        &self.path
    }

    pub(super) async fn verify_rotation(
        &self,
        route: &Arc<SshRoute>,
        stored: &StoredSshHost,
    ) -> Result<(), ServiceError> {
        if stored
            .fingerprint
            .as_deref()
            .is_none_or(|old| old == self.key.fingerprint)
        {
            return Ok(());
        }
        let route = route.clone();
        let stored = stored.clone();
        let candidate = self.path().to_owned();
        tauri::async_runtime::spawn_blocking(move || {
            verify_pinned_runner(&route, &stored, &candidate)
        })
        .await
        .map_err(|_| ServiceError::internal())?
    }

    pub(super) async fn open_client(
        &self,
        route: &Arc<SshRoute>,
        stored: &StoredSshHost,
        principal: WirePrincipal,
        auth_epoch: u64,
    ) -> Result<(DaemonClient, SshReadyBanner), ServiceError> {
        let route = route.clone();
        let stored = stored.clone();
        let candidate = self.path().to_owned();
        tauri::async_runtime::spawn_blocking(move || {
            open_ssh_stdio_client(&route, &stored, &candidate, Some(principal), auth_epoch)
        })
        .await
        .map_err(|_| ServiceError::internal())?
    }

    pub(super) fn commit(
        &self,
        known_hosts: &Path,
        finalize: impl FnOnce() -> Result<(), ServiceError>,
    ) -> Result<(), ServiceError> {
        let before = match fs::read(known_hosts) {
            Ok(bytes) => Some(bytes),
            Err(error) if error.kind() == io::ErrorKind::NotFound => None,
            Err(_) => return Err(ServiceError::internal()),
        };
        pin_known_host(
            known_hosts,
            &self.endpoint.hostname,
            self.endpoint.port,
            &self.key,
        )?;
        if let Err(error) = finalize() {
            let restored = match before {
                Some(contents) => write_private_atomic(known_hosts, &contents).is_ok(),
                None => fs::remove_file(known_hosts).is_ok(),
            };
            if !restored {
                tracing::error!(target: "ssh-hosts", "Could not restore the preceding SSH host pin");
            }
            return Err(error);
        }
        Ok(())
    }
}

pub(super) fn verify_status_identity(
    status: &RunnerStatusOutput,
    banner: &SshReadyBanner,
) -> Result<(), ServiceError> {
    if status.runner_instance_id != banner.runner_instance_id
        || status.public_key != banner.public_key
    {
        return Err(ServiceError::new(
            "runner_identity_unverified",
            "Could not verify the remote Exec runner’s identity.",
            false,
        ));
    }
    Ok(())
}
