//! Persistent account-scoped SSH host catalog (`<app_data>/ssh-hosts/catalog.v1.json`).

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{atomic::AtomicBool, Mutex};

use exec_domain::reliability::ServiceError;
use serde::{Deserialize, Serialize};

#[cfg(test)]
pub use super::catalog_validation::validate_ssh_key_path;
use super::catalog_validation::{
    endpoint_key, ensure_private_dir, mint_ssh_host_id, write_private_atomic,
};
pub use super::catalog_validation::{
    validate_identity_file, validate_label, validate_requested_host_id, StoredSshHost,
};
use super::endpoint::ValidatedEndpoint;
use super::types::{SshHostConnectInput, SshHostUpdateInput};

#[path = "catalog_revocation.rs"]
mod catalog_revocation;

const MAX_HOSTS_PER_USER: usize = 64;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CatalogFile {
    format_version: u32,
    revision: u64,
    hosts: Vec<StoredSshHost>,
}

pub struct SshHostCatalog {
    dir: PathBuf,
    home_root: PathBuf,
    state: Mutex<CatalogFile>,
    pub(super) computer_consent: Mutex<()>,
    pub(super) revocation_sweep: AtomicBool,
}

impl SshHostCatalog {
    pub fn open(data_root: &Path, home_root: &Path) -> Result<Self, ServiceError> {
        let dir = data_root.join("ssh-hosts");
        ensure_private_dir(&dir)?;
        let mut loaded = match fs::read(dir.join("catalog.v1.json")) {
            Ok(bytes) => serde_json::from_slice::<CatalogFile>(&bytes).map_err(|_| {
                err(
                    "ssh_catalog_corrupt",
                    "Exec could not read saved SSH hosts.",
                    false,
                )
            })?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => CatalogFile::default(),
            Err(_) => {
                return Err(err(
                    "ssh_catalog_unavailable",
                    "Exec could not access saved SSH hosts.",
                    true,
                ))
            }
        };
        loaded.format_version = 1;
        Ok(Self {
            dir,
            home_root: home_root.to_path_buf(),
            state: Mutex::new(loaded),
            computer_consent: Mutex::new(()),
            revocation_sweep: AtomicBool::new(false),
        })
    }

    pub fn known_hosts_path(&self) -> PathBuf {
        self.dir.join("known_hosts")
    }

    pub fn home_root(&self) -> &Path {
        &self.home_root
    }

    pub fn list_for_user(&self, user_id: &str) -> Result<(u64, Vec<StoredSshHost>), ServiceError> {
        let guard = self.state.lock().map_err(|_| ServiceError::internal())?;
        let hosts = guard
            .hosts
            .iter()
            .filter(|h| h.owner_user_id == user_id)
            .cloned()
            .collect();
        Ok((guard.revision, hosts))
    }

    pub fn get_for_user(
        &self,
        user_id: &str,
        host_id: &str,
    ) -> Result<StoredSshHost, ServiceError> {
        let guard = self.state.lock().map_err(|_| ServiceError::internal())?;
        let idx = find_owned_index(&guard.hosts, user_id, host_id)?;
        Ok(guard.hosts[idx].clone())
    }

    pub fn upsert_for_connect(
        &self,
        user_id: &str,
        input: &SshHostConnectInput,
        validated: &ValidatedEndpoint,
        now_ms: i64,
    ) -> Result<(u64, StoredSshHost), ServiceError> {
        let label = validate_label(&input.label)?;
        let identity_file = validate_identity_file(
            input.auth_method,
            input.identity_file.as_deref(),
            &self.home_root,
        )?;
        let target_key = endpoint_key(
            &validated.username,
            &validated.hostname,
            validated.port,
            validated.ssh_config_alias.as_deref(),
        );
        let mut guard = self.state.lock().map_err(|_| ServiceError::internal())?;
        if let Some(existing_id) = &input.host_id {
            let idx = find_owned_index(&guard.hosts, user_id, existing_id)?;
            if guard.hosts[idx].revocation_pending_at_ms.is_some() {
                return Err(super::revocations::revocation_pending());
            }
            if guard.hosts.iter().enumerate().any(|(i, h)| {
                i != idx && h.owner_user_id == user_id && h.normalized_endpoint_key() == target_key
            }) {
                return Err(duplicate_host_error());
            }
            let host = &mut guard.hosts[idx];
            host.label = label;
            host.hostname = validated.hostname.clone();
            host.username = validated.username.clone();
            host.port = validated.port;
            host.auth_method = input.auth_method;
            host.identity_file = identity_file;
            host.ssh_config_alias = validated.ssh_config_alias.clone();
            host.updated_at_ms = now_ms;
            let saved = host.clone();
            return self.bump_and_persist(&mut guard, saved);
        }

        let user_hosts: Vec<_> = guard
            .hosts
            .iter()
            .filter(|h| h.owner_user_id == user_id)
            .collect();
        if user_hosts
            .iter()
            .any(|h| h.normalized_endpoint_key() == target_key)
        {
            return Err(duplicate_host_error());
        }
        if user_hosts.len() >= MAX_HOSTS_PER_USER {
            return Err(err("ssh_host_limit", "SSH host limit reached.", false));
        }
        let record = StoredSshHost::new_unverified(
            mint_ssh_host_id(&guard.hosts)?,
            user_id.to_owned(),
            label,
            validated,
            input.auth_method,
            identity_file,
            now_ms,
        );
        guard.hosts.push(record.clone());
        self.bump_and_persist(&mut guard, record)
    }

    pub fn mutate_for_user<F>(
        &self,
        user_id: &str,
        host_id: &str,
        expected_revision: Option<u64>,
        mutate: F,
    ) -> Result<(u64, StoredSshHost), ServiceError>
    where
        F: FnOnce(&mut StoredSshHost) -> Result<(), ServiceError>,
    {
        let mut guard = self.state.lock().map_err(|_| ServiceError::internal())?;
        if expected_revision.is_some_and(|exp| guard.revision != exp) {
            return Err(err(
                "ssh_host_conflict",
                "SSH host settings changed. Refresh and try again.",
                true,
            ));
        }
        let idx = find_owned_index(&guard.hosts, user_id, host_id)?;
        if guard.hosts[idx].revocation_pending_at_ms.is_some() {
            return Err(super::revocations::revocation_pending());
        }
        let mut updated = guard.hosts[idx].clone();
        mutate(&mut updated)?;
        let previous = std::mem::replace(&mut guard.hosts[idx], updated.clone());
        self.bump_and_persist(&mut guard, updated).inspect_err(|_| {
            guard.hosts[idx] = previous;
        })
    }

    pub fn apply_update(
        &self,
        user_id: &str,
        input: &SshHostUpdateInput,
        now_ms: i64,
    ) -> Result<(u64, StoredSshHost), ServiceError> {
        let next_label = input.label.as_deref().map(validate_label).transpose()?;
        self.mutate_for_user(user_id, &input.host_id, input.expected_revision, |host| {
            if let Some(label) = next_label {
                host.label = label;
            }
            if input.computer_use_opt_in.is_some() {
                host.pending_consent_revoke = true;
            }
            host.updated_at_ms = now_ms;
            Ok(())
        })
    }

    pub fn remove_for_user(
        &self,
        user_id: &str,
        host_id: &str,
    ) -> Result<(u64, StoredSshHost), ServiceError> {
        let mut guard = self.state.lock().map_err(|_| ServiceError::internal())?;
        let idx = find_owned_index(&guard.hosts, user_id, host_id)?;
        let removed = guard.hosts.remove(idx);
        self.bump_and_persist(&mut guard, removed.clone())
            .inspect_err(|_| {
                guard.hosts.insert(idx, removed);
            })
    }

    fn bump_and_persist(
        &self,
        guard: &mut CatalogFile,
        item: StoredSshHost,
    ) -> Result<(u64, StoredSshHost), ServiceError> {
        let previous_revision = guard.revision;
        guard.revision = guard.revision.saturating_add(1);
        let result = serde_json::to_vec_pretty(guard)
            .map_err(|_| ServiceError::internal())
            .and_then(|bytes| write_private_atomic(&self.dir.join("catalog.v1.json"), &bytes));
        if let Err(error) = result {
            guard.revision = previous_revision;
            return Err(error);
        }
        Ok((guard.revision, item))
    }
}

fn find_owned_index(
    hosts: &[StoredSshHost],
    user_id: &str,
    host_id: &str,
) -> Result<usize, ServiceError> {
    validate_requested_host_id(host_id)?;
    let idx = hosts
        .iter()
        .position(|h| h.id == host_id)
        .ok_or_else(|| err("host_not_found", "SSH host not found.", false))?;
    if hosts[idx].owner_user_id != user_id {
        return Err(err(
            "unauthorized",
            "Access denied for this SSH host.",
            false,
        ));
    }
    Ok(idx)
}

fn duplicate_host_error() -> ServiceError {
    err(
        "duplicate_ssh_host",
        "This SSH host is already saved.",
        false,
    )
}
fn err(code: &'static str, msg: &'static str, retryable: bool) -> ServiceError {
    ServiceError::new(code, msg, retryable)
}
