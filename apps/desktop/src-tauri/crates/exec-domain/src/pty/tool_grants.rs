//! Private native-terminal authority, retained only by its launch/process owner.
use super::process_identity::ProcessIdentity;
use super::*;
use sha2::{Digest, Sha256};
use std::sync::Weak;

const MAX_GRANTS: usize = 256;
const LIFETIME_MS: i64 = 12 * 60 * 60 * 1000;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TerminalToolScope {
    pub user_id: String,
    pub account_epoch: u64,
    pub thread_id: String,
    pub terminal_id: String,
    pub project_id: String,
    pub workspace_path: String,
    pub harness_id: String,
    pub capability_id: String,
    pub expires_at_ms: i64,
}

struct Entry {
    scope: TerminalToolScope,
    valid: Arc<dyn Fn() -> bool + Send + Sync>,
    process: Option<ProcessIdentity>,
    droid_worker: Option<ProcessIdentity>,
}

#[derive(Default)]
pub struct TerminalToolGrants(Mutex<Vec<Entry>>, std::sync::Condvar);

/// Its last native process owner dropping revokes the exact grant, including a failed spawn.
pub struct TerminalToolGrant {
    registry: Weak<TerminalToolGrants>,
    capability_id: String,
    harness_id: String,
    #[cfg(unix)]
    prime: Option<super::prime_mcp::PrimeMcp>,
}
impl TerminalToolGrant {
    pub(super) fn harness_id(&self) -> &str {
        &self.harness_id
    }
    #[cfg(unix)]
    pub(super) fn attach_prime(&mut self, prime: super::prime_mcp::PrimeMcp) {
        self.prime = Some(prime);
    }
    #[cfg(unix)]
    pub(super) fn prime_socket(&self) -> Option<&Path> {
        self.prime.as_ref().map(|owner| owner.socket_path())
    }
    pub(super) fn close_tools(&mut self) -> Result<(), ()> {
        #[cfg(unix)]
        if let Some(prime) = &mut self.prime {
            prime.close_confirmed()?;
        }
        Ok(())
    }
    pub(super) fn bind_process(&self, process_id: Option<u32>) {
        if let Some(registry) = self.registry.upgrade() {
            let process = process_id.and_then(ProcessIdentity::capture);
            let mut entries = registry.0.lock().unwrap_or_else(|p| p.into_inner());
            if process.is_none() {
                entries.retain(|entry| entry.scope.capability_id != self.capability_id);
            }
            if let Some(entry) = entries
                .iter_mut()
                .find(|entry| entry.scope.capability_id == self.capability_id)
            {
                entry.process = process;
            }
            registry.1.notify_all();
        }
    }
}
impl Drop for TerminalToolGrant {
    fn drop(&mut self) {
        if let Some(registry) = self.registry.upgrade() {
            registry
                .0
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .retain(|entry| entry.scope.capability_id != self.capability_id);
            registry.1.notify_all();
        }
    }
}

fn digest(token: &str) -> String {
    format!("{:x}", Sha256::digest(token.as_bytes()))
}

impl TerminalToolGrants {
    pub(super) fn issue(
        self: &Arc<Self>,
        mut scope: TerminalToolScope,
        valid: Arc<dyn Fn() -> bool + Send + Sync>,
    ) -> Result<(String, TerminalToolGrant), ServiceError> {
        if !valid() {
            return Err(super::user_mcp::unavailable());
        }
        let now = chrono::Utc::now().timestamp_millis();
        let mut bytes = [0_u8; 32];
        getrandom::getrandom(&mut bytes).map_err(|_| ServiceError::internal())?;
        let token = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes);
        scope.capability_id = digest(&token);
        scope.expires_at_ms = now.saturating_add(LIFETIME_MS);
        let capability_id = scope.capability_id.clone();
        let harness_id = scope.harness_id.clone();
        let mut entries = self.0.lock().map_err(|_| ServiceError::internal())?;
        entries.retain(|entry| entry.scope.expires_at_ms > now);
        if entries.len() >= MAX_GRANTS
            || entries
                .iter()
                .any(|entry| entry.scope.terminal_id == scope.terminal_id)
        {
            return Err(super::user_mcp::unavailable());
        }
        entries.push(Entry {
            scope,
            valid,
            process: None,
            droid_worker: None,
        });
        Ok((
            token,
            TerminalToolGrant {
                registry: Arc::downgrade(self),
                capability_id,
                harness_id,
                #[cfg(unix)]
                prime: None,
            },
        ))
    }

    /// Clone the callback before invoking account/store authority, never under the registry lock.
    pub fn verify(&self, token: &str) -> Option<TerminalToolScope> {
        let hash = digest(token);
        let entries = self.0.lock().ok()?;
        let (entries, _) = self
            .1
            .wait_timeout_while(entries, Duration::from_secs(2), |entries| {
                entries.iter().any(|entry| {
                    entry.scope.harness_id == "prime_agent"
                        && entry.scope.capability_id == hash
                        && entry.process.is_none()
                })
            })
            .ok()?;
        let scope = entries
            .iter()
            .find(|entry| {
                entry.scope.harness_id == "prime_agent" && entry.scope.capability_id == hash
            })?
            .scope
            .clone();
        drop(entries);
        self.valid(&scope).then_some(scope)
    }

    /// Only the listener supplies an OS-verified immediate relay parent, never an MCP argument.
    pub fn for_process(&self, process_id: u32) -> Option<TerminalToolScope> {
        let process = ProcessIdentity::capture(process_id)?;
        let entries = self.0.lock().ok()?;
        let (entries, _) = self
            .1
            .wait_timeout_while(entries, Duration::from_secs(2), |entries| {
                !entries.iter().any(|entry| {
                    entry.process == Some(process) || entry.droid_worker == Some(process)
                }) && entries.iter().any(|entry| entry.process.is_none())
            })
            .ok()?;
        let direct = entries
            .iter()
            .find(|entry| entry.process == Some(process) || entry.droid_worker == Some(process))
            .map(|entry| entry.scope.clone());
        let droids = entries
            .iter()
            .filter_map(|entry| {
                (entry.scope.harness_id == "droid" && entry.droid_worker.is_none())
                    .then(|| entry.process.map(|leader| (entry.scope.clone(), leader)))
                    .flatten()
            })
            .collect::<Vec<_>>();
        drop(entries);
        if let Some(scope) = direct {
            return self.valid(&scope).then_some(scope);
        }
        for (scope, leader) in droids {
            if super::droid_process::verified_worker(process_id, leader) != Some(process) {
                continue;
            }
            let mut entries = self.0.lock().ok()?;
            let Some(entry) = entries
                .iter_mut()
                .find(|entry| entry.scope == scope && entry.process == Some(leader))
            else {
                continue;
            };
            // A terminal admits its first verified vendor worker for its whole lifetime.
            // Replacing a dead worker would revive already admitted MCP sessions.
            if entry.droid_worker.is_some_and(|worker| worker != process) {
                continue;
            }
            entry.droid_worker = Some(process);
            drop(entries);
            return self.valid(&scope).then_some(scope);
        }
        None
    }

    pub fn valid(&self, scope: &TerminalToolScope) -> bool {
        let retained = self.0.lock().ok().and_then(|entries| {
            entries
                .iter()
                .find(|entry| entry.scope == *scope)
                .map(|entry| (entry.valid.clone(), entry.process, entry.droid_worker))
        });
        let Some((validator, Some(process), droid_worker)) = retained else {
            return false;
        };
        if scope.expires_at_ms <= chrono::Utc::now().timestamp_millis() || !validator() {
            return false;
        }
        if !process.is_live() || droid_worker.is_some_and(|worker| !worker.is_live()) {
            return false;
        }
        self.0
            .lock()
            .is_ok_and(|entries| entries.iter().any(|entry| entry.scope == *scope))
    }
}

#[cfg(all(test, unix))]
#[path = "tool_grants_tests.rs"]
mod tests;
