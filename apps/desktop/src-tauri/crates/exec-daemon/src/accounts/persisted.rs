use super::{fence, file_records, Record};
use exec_domain::auth_session::{AccountError, AccountLease};
use std::path::{Path, PathBuf};
use std::sync::Arc;

pub(super) trait RecordStore: Send + Sync {
    fn read(&self) -> Result<Option<Record>, AccountError>;
    fn write(&self, record: &Record) -> Result<(), AccountError>;
    fn reset(&self, record: &Record) -> Result<(), AccountError> {
        self.write(record)
    }
}

pub(super) struct PersistedAccount {
    root: PathBuf,
    records: Arc<dyn RecordStore>,
}

impl PersistedAccount {
    pub(super) fn open(root: &Path) -> Arc<Self> {
        Self::with_store(root, Arc::new(file_records::FileRecords::new(root)))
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
        // Recheck the durable fence after record IO closes a concurrent account change.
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
        let previous_result = fence::read_optional(&self.root);
        if user_id.is_some() {
            previous_result.as_ref().map_err(|error| *error)?;
        }
        let stored_result = self.records.read();
        if user_id.is_some() {
            stored_result.as_ref().map_err(|error| *error)?;
        }
        let stored = stored_result.as_ref().ok().and_then(|value| value.clone());
        let previous = if user_id.is_some() {
            previous_result?.unwrap_or(0)
        } else {
            recovery_floor(previous_result, &stored_result)?
        };
        if let Some(record) = stored.as_ref() {
            if user_id.is_some()
                && record.version == 1
                && record.epoch > 0
                && record.epoch <= i64::MAX as u64
                && record.epoch == previous
                && record.user_id.as_deref() == user_id
                && fence::read(&self.root).ok() == Some(previous)
            {
                return Ok(());
            }
        }
        let secure_previous = stored
            .filter(|record| {
                record.version == 1 && record.epoch <= i64::MAX as u64 && record.epoch == previous
            })
            .map_or(0, |record| record.epoch);
        let clock = chrono::Utc::now().timestamp_millis().max(1) as u64;
        let epoch = previous
            .max(secure_previous)
            .checked_add(1)
            .filter(|epoch| *epoch <= i64::MAX as u64)
            .ok_or(AccountError::Invalid)?
            .max(clock);
        // Revoke first. A failed account write cannot revive the old epoch.
        let record = Record {
            version: 1,
            epoch,
            user_id: user_id.map(str::to_owned),
        };
        if user_id.is_none() {
            fence::reset(&self.root, epoch)?;
            self.records.reset(&record)
        } else {
            fence::write(&self.root, epoch)?;
            self.records.write(&record)
        }
    }
}

fn recovery_floor(
    epoch: Result<Option<u64>, AccountError>,
    record: &Result<Option<Record>, AccountError>,
) -> Result<u64, AccountError> {
    let stored_epoch = match record {
        Ok(Some(record))
            if record.version == 1 && record.epoch > 0 && record.epoch <= i64::MAX as u64 =>
        {
            Some(record.epoch)
        }
        _ => None,
    };
    // Either safe record can retain a historical lease above the current clock.
    // Even when they disagree, reset must advance beyond both trustworthy floors.
    if let Ok(Some(epoch)) = epoch {
        return Ok(epoch.max(stored_epoch.unwrap_or(0)));
    }
    if let Some(epoch) = stored_epoch {
        return Ok(epoch);
    }
    if matches!(epoch, Ok(None)) && matches!(record, Ok(None)) {
        return Ok(0); // A new installation has no historical authority.
    }
    // A clock can roll back. With both durable floors lost, inventing zero can
    // reissue an old effect lease after login, so explicit recovery stays denied.
    Err(epoch.err().unwrap_or(AccountError::Invalid))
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
