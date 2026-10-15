//! The daemon's ephemeral Canvas capability registry (contracts 12.4.2).
//!
//! One in-memory entry per Canvas session, at most sixteen, holding only the SHA-256 of the secret.
//! Every method copies what it needs out of the registry mutex, DROPS it, and only then calls the
//! clock, the account port or the runtime; the final locked step re-finds the SAME entry id and
//! re-enforces expiry. The registry calls the runtime with no lock held and the runtime calls the
//! registry only after releasing its own locks. The runtime owns the registry strongly; the registry
//! holds the runtime weakly, so there is no cycle and a dropped runtime fails closed.

use std::sync::{Arc, Mutex, Weak};

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use exec_domain::auth_session::{AccountLease, AuthSessionPort};
use exec_domain::harness_host::runtime::{
    CanvasMcpCapabilityPort, CanvasMcpGrantRequest, HarnessHostRuntime,
};
use exec_domain::reliability::ServiceError;
use exec_domain::Clock;
use exec_mcp_hub::CanvasScope;
use sha2::{Digest, Sha256};

const MAX_ENTRIES: usize = 16;
const LIFETIME_MS: i64 = 43_200_000;

pub(super) struct Entry {
    pub(super) id: u64,
    pub(super) sha256: [u8; 32],
    pub(super) request: CanvasMcpGrantRequest,
    pub(super) expires_at_ms: i64,
}

#[derive(Default)]
pub(super) struct Inner {
    pub(super) entries: Vec<Entry>,
    pub(super) next_id: u64,
    pub(super) runtime: Option<Weak<HarnessHostRuntime>>,
}

pub struct CanvasGrants {
    pub(super) inner: Mutex<Inner>,
    accounts: Arc<dyn AuthSessionPort>,
    clock: Arc<dyn Clock>,
    lifetime_ms: i64,
}

/// Never prints a secret, a digest or a request: only how many grants exist.
impl std::fmt::Debug for CanvasGrants {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let entries = self.inner.lock().map_or(0, |inner| inner.entries.len());
        formatter
            .debug_struct("CanvasGrants")
            .field("entries", &entries)
            .finish()
    }
}

pub(super) fn digest(secret: &str) -> [u8; 32] {
    Sha256::digest(secret.as_bytes()).into()
}

pub(super) fn capability_id(sha256: &[u8; 32]) -> String {
    let mut id = String::with_capacity(16);
    for byte in &sha256[..8] {
        id.push_str(&format!("{byte:02x}"));
    }
    id
}

fn new_secret() -> Result<String, ServiceError> {
    let mut bytes = [0_u8; 32];
    getrandom::getrandom(&mut bytes).map_err(|_| ServiceError::internal())?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

fn signed_out() -> ServiceError {
    ServiceError::new("signed_out", "Sign in to continue.", false)
}

fn unavailable() -> ServiceError {
    ServiceError::new(
        "scoped_session_unavailable",
        "This scoped session is no longer available.",
        false,
    )
}

impl CanvasGrants {
    pub fn new(accounts: Arc<dyn AuthSessionPort>, clock: Arc<dyn Clock>) -> Arc<Self> {
        Self::build(accounts, clock, LIFETIME_MS)
    }

    #[cfg(test)]
    pub(crate) fn with_lifetime_ms(
        accounts: Arc<dyn AuthSessionPort>,
        clock: Arc<dyn Clock>,
        lifetime_ms: i64,
    ) -> Arc<Self> {
        Self::build(accounts, clock, lifetime_ms)
    }

    fn build(
        accounts: Arc<dyn AuthSessionPort>,
        clock: Arc<dyn Clock>,
        lifetime_ms: i64,
    ) -> Arc<Self> {
        Arc::new(Self {
            inner: Mutex::new(Inner::default()),
            accounts,
            clock,
            lifetime_ms,
        })
    }

    /// True only for the first bind.
    pub fn bind_runtime(&self, runtime: Weak<HarnessHostRuntime>) -> bool {
        let Ok(mut inner) = self.inner.lock() else {
            return false;
        };
        if inner.runtime.is_some() {
            return false;
        }
        inner.runtime = Some(runtime);
        true
    }

    fn runtime(&self) -> Option<Arc<HarnessHostRuntime>> {
        self.inner.lock().ok()?.runtime.as_ref()?.upgrade()
    }

    fn lease_current(&self, request: &CanvasMcpGrantRequest) -> bool {
        self.accounts
            .require(&request.account.user_id)
            .is_ok_and(|lease: AccountLease| lease.epoch == request.account.epoch)
    }

    fn remove_id(&self, id: u64) {
        if let Ok(mut inner) = self.inner.lock() {
            inner.entries.retain(|entry| entry.id != id);
        }
    }

    /// Copy the entry out, then clock, account, runtime (authority LAST), clock again, and relock the
    /// SAME entry id requiring it is present and unexpired. `effects` selects the Ready-and-prompted gate.
    pub(super) fn authorized(
        &self,
        request: &CanvasMcpGrantRequest,
        id: u64,
        expires_at_ms: i64,
        effects: bool,
    ) -> bool {
        if self.clock.now_millis() >= expires_at_ms || !self.lease_current(request) {
            return false;
        }
        let now = self.clock.now_millis();
        let Some(runtime) = self.runtime() else {
            return false;
        };
        let admitted = if effects {
            runtime.canvas_session_is_ready(request)
        } else {
            runtime.canvas_session_is_admitted(request)
        };
        admitted
            && self.inner.lock().is_ok_and(|inner| {
                inner
                    .entries
                    .iter()
                    .any(|entry| entry.id == id && entry.expires_at_ms > now)
            })
    }

    /// The scope must equal the retained entry in EVERY field, so a scope altered inside a long-lived
    /// hub session grants nothing.
    pub(super) fn entry_for(
        &self,
        scope: &CanvasScope,
    ) -> Option<(u64, CanvasMcpGrantRequest, i64)> {
        let inner = self.inner.lock().ok()?;
        let entry = inner
            .entries
            .iter()
            .find(|entry| entry.request.harness_session_id == scope.harness_session_id)?;
        let request = &entry.request;
        (request.account.user_id == scope.user_id
            && request.account.epoch == scope.account_epoch
            && request.thread_id == scope.thread_id
            && request.project_id == scope.project_id
            && request.run_id == scope.run_id
            && capability_id(&entry.sha256) == scope.capability_id)
            .then(|| (entry.id, request.clone(), entry.expires_at_ms))
    }

    /// The inherent Canvas EFFECT gate: the exact entry, the current account, and the runtime's exact
    /// `Ready` slot whose first native send was dispatched. Not a hub trait method.
    pub fn effect_ready(&self, scope: &CanvasScope) -> bool {
        self.entry_for(scope)
            .is_some_and(|(id, request, expires)| self.authorized(&request, id, expires, true))
    }
}

impl CanvasMcpCapabilityPort for CanvasGrants {
    fn issue(&self, request: CanvasMcpGrantRequest) -> Result<String, ServiceError> {
        let now = self.clock.now_millis();
        if !self.lease_current(&request) {
            return Err(signed_out());
        }
        let runtime = self.runtime().ok_or_else(|| {
            ServiceError::new(
                "unsupported_capability",
                "Canvas is not available for this agent yet. Choose another agent.",
                false,
            )
        })?;
        if !runtime.canvas_session_is_admitted(&request) {
            return Err(unavailable());
        }
        let secret = new_secret()?;
        let sha256 = digest(&secret);
        let id = {
            let mut inner = self.inner.lock().map_err(|_| ServiceError::internal())?;
            inner.entries.retain(|entry| entry.expires_at_ms > now);
            if inner
                .entries
                .iter()
                .any(|entry| entry.request.harness_session_id == request.harness_session_id)
            {
                return Err(unavailable());
            }
            if inner.entries.len() >= MAX_ENTRIES {
                return Err(ServiceError::new(
                    "scoped_session_capacity",
                    "Too many scoped agent sessions are already running. Finish one and try again.",
                    true,
                ));
            }
            let id = inner
                .next_id
                .checked_add(1)
                .ok_or_else(ServiceError::internal)?;
            inner.next_id = id;
            inner.entries.push(Entry {
                id,
                sha256,
                request: request.clone(),
                expires_at_ms: now.saturating_add(self.lifetime_ms),
            });
            id
        };
        // Post-insert recheck, no lock held, authority last: an invalidation that ran before the
        // entry existed is still seen, and only THIS entry is removed on failure.
        let accepted = self.lease_current(&request) && {
            let now2 = self.clock.now_millis();
            runtime.canvas_session_is_admitted(&request)
                && self.inner.lock().is_ok_and(|inner| {
                    inner
                        .entries
                        .iter()
                        .any(|entry| entry.id == id && entry.expires_at_ms > now2)
                })
        };
        if !accepted {
            self.remove_id(id);
            return Err(unavailable());
        }
        Ok(secret)
    }

    /// Calls nothing: lock, remove, return.
    fn revoke_session(&self, harness_session_id: &str) {
        if let Ok(mut inner) = self.inner.lock() {
            inner
                .entries
                .retain(|entry| entry.request.harness_session_id != harness_session_id);
        }
    }
}
