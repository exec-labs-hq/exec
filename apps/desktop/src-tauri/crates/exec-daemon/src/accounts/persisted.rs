use super::{fence, keychain, Record};
use exec_domain::auth_session::{AccountError, AccountLease};
use std::path::{Path, PathBuf};
use std::sync::Arc;

pub(super) trait RecordStore: Send + Sync {
    fn read(&self) -> Result<Option<Record>, AccountError>;
    fn write(&self, record: &Record) -> Result<(), AccountError>;
}

pub(super) struct PersistedAccount {
    root: PathBuf,
    records: Arc<dyn RecordStore>,
}

impl PersistedAccount {
    pub(super) fn open(root: &Path) -> Arc<Self> {
        Self::with_store(root, Arc::new(keychain::KeychainRecords::new(root)))
    }

    pub(super) fn with_store(root: &Path, records: Arc<dyn RecordStore>) -> Arc<Self> {
        Arc::new(Self {
            root: root.to_owned(),
            records,
        })
    }

    pub(super) fn read(&self) -> Result<Option<AccountLease>, AccountError> {
        let epoch = fence::read(&self.root)?;
        let Some(record) = self.records.read()? else {
            return Ok(None);
        };
        // Read again after Keychain IO to close a concurrent switch/sign-out gap.
        if record.version != 1
            || record.epoch == 0
            || record.epoch > i64::MAX as u64
            || record.epoch != epoch
            || fence::read(&self.root)? != epoch
        {
            return Err(AccountError::Changed);
        }
        match record.user_id {
            Some(user_id) if valid_user(&user_id) => Ok(Some(AccountLease { user_id, epoch })),
            None => Ok(None),
            _ => Err(AccountError::Invalid),
        }
    }

    #[cfg(test)]
    pub(super) fn attest_fixture(&self, user_id: Option<&str>) -> Result<(), AccountError> {
        if self.records.read()?.is_none() {
            fence::write(&self.root, 1)?;
            return self.records.write(&Record {
                version: 1,
                epoch: 1,
                user_id: user_id.map(str::to_owned),
            });
        }
        self.publish(user_id)
    }

    pub(super) fn publish(&self, user_id: Option<&str>) -> Result<(), AccountError> {
        if user_id.is_some_and(|id| !valid_user(id)) {
            return Err(AccountError::Invalid);
        }
        let _lock = fence::lock(&self.root)?;
        if let Ok(current) = self.read() {
            if current.as_ref().map(|a| a.user_id.as_str()) == user_id && current.is_some() {
                return Ok(());
            }
        }
        let previous = fence::read(&self.root).unwrap_or(0);
        let secure_previous = self
            .records
            .read()
            .ok()
            .flatten()
            .map_or(0, |record| record.epoch);
        let clock = chrono::Utc::now().timestamp_millis().max(1) as u64;
        let epoch = previous
            .max(secure_previous)
            .checked_add(1)
            .ok_or(AccountError::Invalid)?
            .max(clock);
        // Revoke first. A failed/late secure-store write cannot revive the old epoch.
        fence::write(&self.root, epoch)?;
        self.records.write(&Record {
            version: 1,
            epoch,
            user_id: user_id.map(str::to_owned),
        })
    }
}

fn valid_user(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 256
        && id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"_-.".contains(&c))
}

#[cfg(test)]
#[derive(Default)]
pub(super) struct MemoryRecords {
    pub(super) record: std::sync::Mutex<Option<Record>>,
    pub(super) locked: std::sync::atomic::AtomicBool,
}

#[cfg(test)]
impl RecordStore for MemoryRecords {
    fn read(&self) -> Result<Option<Record>, AccountError> {
        if self.locked.load(std::sync::atomic::Ordering::SeqCst) {
            return Err(AccountError::Unavailable);
        }
        self.record
            .lock()
            .map(|v| v.clone())
            .map_err(|_| AccountError::Unavailable)
    }
    fn write(&self, record: &Record) -> Result<(), AccountError> {
        if self.locked.load(std::sync::atomic::Ordering::SeqCst) {
            return Err(AccountError::Unavailable);
        }
        *self.record.lock().map_err(|_| AccountError::Unavailable)? = Some(record.clone());
        Ok(())
    }
}
