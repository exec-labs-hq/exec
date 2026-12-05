//! Persisted native account authority and revocation, separate from channels.
mod fence;
mod file_records;
#[cfg(test)]
mod file_tests;
#[cfg(test)]
mod observation_race_tests;
pub mod oss_token;
mod persisted;
pub mod private_file;
#[cfg(test)]
mod reset_tests;
mod revoke;
#[cfg(test)]
mod tests;

use exec_domain::auth_session::{AccountError, AccountLease, AuthSessionPort};
use exec_domain::loops::schedule::runner::CurrentUser;
use exec_domain::store::Store;
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::sync::{Arc, Mutex};

use persisted::PersistedAccount;

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Record {
    version: u8,
    epoch: u64,
    user_id: Option<String>,
}

pub struct AccountAuthority {
    source: Arc<PersistedAccount>,
    store: Arc<Store>,
    observed: Mutex<Option<Option<AccountLease>>>,
    oss_token: Option<oss_token::OssTokenCache>,
    #[cfg(test)]
    fixture: bool,
    #[cfg(test)]
    _fixture_root: Option<tempfile::TempDir>,
}

impl AccountAuthority {
    pub fn open(data_root: &Path, store: Arc<Store>) -> Arc<Self> {
        Self::with_source_and_token(
            PersistedAccount::open(data_root),
            store,
            Some(oss_token::OssTokenCache::new(data_root)),
        )
    }

    #[allow(dead_code)]
    fn with_source(source: Arc<PersistedAccount>, store: Arc<Store>) -> Arc<Self> {
        Self::with_source_and_token(source, store, None)
    }

    fn with_source_and_token(
        source: Arc<PersistedAccount>,
        store: Arc<Store>,
        oss_token: Option<oss_token::OssTokenCache>,
    ) -> Arc<Self> {
        Arc::new(Self {
            source,
            store,
            observed: Mutex::new(None),
            oss_token,
            #[cfg(test)]
            fixture: false,
            #[cfg(test)]
            _fixture_root: None,
        })
    }

    pub fn oss_local_token(&self) -> Option<String> {
        self.oss_token
            .as_ref()
            .and_then(oss_token::OssTokenCache::get)
    }

    pub(crate) fn persisted_lease(data_root: &Path) -> Option<AccountLease> {
        PersistedAccount::open(data_root).read().ok().flatten()
    }

    pub fn permits(&self, user_id: &str) -> bool {
        self.require(user_id).is_ok()
    }

    /// Session-update has already checked the exact active channel and epoch.
    /// A channel may revoke authority but cannot create a new native account.
    pub fn observe_session(&self, user_id: Option<&str>) -> Result<(), AccountError> {
        #[cfg(test)]
        if self.fixture {
            self.source.publish(user_id)?;
        }
        match user_id {
            Some(user) => self.require(user).map(|_| ()),
            None => self.current_account().map(|_| ()),
        }
    }

    /// Attests or revokes headless runner enrollment authority and immediately
    /// runs observation fencing so revoked enrollments drop capabilities at once.
    pub fn attest_runner(&self, user_id: Option<&str>) -> Result<(), AccountError> {
        #[cfg(test)]
        if self.fixture {
            self.source.attest_fixture(user_id)?;
            let _ = self.current_account()?;
            return Ok(());
        }
        self.source.publish(user_id)?;
        let _ = self.current_account()?;
        Ok(())
    }

    #[cfg(test)]
    pub(crate) fn fixture(store: Arc<Store>) -> Arc<Self> {
        let root = tempfile::Builder::new()
            .prefix("account-")
            .tempdir_in(std::env::temp_dir().canonicalize().unwrap())
            .unwrap();
        let source = PersistedAccount::with_store(
            root.path(),
            Arc::new(persisted::MemoryRecords::default()),
        );
        let oss_token = Some(oss_token::OssTokenCache::new(root.path()));
        Arc::new(Self {
            source,
            store,
            observed: Mutex::new(None),
            oss_token,
            fixture: true,
            _fixture_root: Some(root),
        })
    }

    #[cfg(test)]
    pub(crate) fn attest_fixture(&self, user_id: Option<&str>) {
        if self.fixture && user_id.is_some() {
            // Test host publication models the native shell, never production IPC.
            let _ = self.source.attest_fixture(user_id);
        }
    }
}

impl AuthSessionPort for AccountAuthority {
    fn current_account(&self) -> Result<Option<AccountLease>, AccountError> {
        // Read and apply observations in one order. An older read must not
        // revoke capabilities already admitted by a newer account observation.
        let mut observed = self
            .observed
            .lock()
            .map_err(|_| AccountError::Unavailable)?;
        let result = self.source.read();
        // Uncertainty denies new effects, but is not evidence of sign-out.
        // Keep the last observation and live-session fences until a verified
        // account change or explicit invalid authority can revoke them.
        if matches!(result, Err(AccountError::Unavailable)) {
            return result;
        }
        let active = result.as_ref().ok().and_then(|value| value.clone());
        if observed.as_ref() != Some(&active) {
            revoke::except(&self.store, active.as_ref())?;
            *observed = Some(active);
        }
        result
    }
}

impl CurrentUser for AccountAuthority {
    fn current_user_id(&self) -> Option<String> {
        self.current_account()
            .ok()
            .flatten()
            .map(|account| account.user_id)
    }
}

/// Called only by the trusted native shell after its verified session changes.
/// Publication works when execd or its authenticated channel is absent.
pub fn publish_native_account(data_root: &Path, user_id: Option<&str>) -> Result<(), AccountError> {
    PersistedAccount::open(data_root).publish(user_id)
}

/// Locks an unclaimed headless runner to its first verified SSH owner, refusing
/// any different Exec account once bound (same-account locking).
pub fn bind_runner_owner_if_unclaimed(data_root: &Path, user_id: &str) -> Result<(), AccountError> {
    let account = PersistedAccount::open(data_root);
    match account.read() {
        Ok(Some(existing)) if existing.user_id == user_id => Ok(()),
        Ok(Some(_)) => Err(AccountError::Invalid),
        Ok(None) => account.publish(Some(user_id)),
        Err(AccountError::Unavailable) if fence::read_optional(data_root)?.is_none() => {
            account.publish(Some(user_id))
        }
        Err(err) => Err(err),
    }
}
