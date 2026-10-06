//! Private durable account epoch, written before account publication.
use super::private_file::{PrivateDirectory, PrivateLock};
use exec_domain::auth_session::AccountError;
use std::path::Path;
use std::time::Duration;

const EPOCH: &str = "active-account.epoch";

pub(super) fn read_optional(root: &Path) -> Result<Option<u64>, AccountError> {
    PrivateDirectory::open(root)?
        .read(EPOCH, 32)?
        .map(|bytes| {
            let epoch = std::str::from_utf8(&bytes)
                .map_err(|_| AccountError::Invalid)?
                .parse::<u64>()
                .map_err(|_| AccountError::Invalid)?;
            if epoch == 0 || epoch > i64::MAX as u64 {
                return Err(AccountError::Invalid);
            }
            Ok(epoch)
        })
        .transpose()
}

pub(super) fn read(root: &Path) -> Result<u64, AccountError> {
    read_optional(root)?.ok_or(AccountError::Unavailable)
}

pub(super) fn write(root: &Path, epoch: u64) -> Result<(), AccountError> {
    PrivateDirectory::open(root)?.write(EPOCH, epoch.to_string().as_bytes(), 32)?;
    Ok(())
}

pub(super) fn reset(root: &Path, epoch: u64) -> Result<(), AccountError> {
    PrivateDirectory::open(root)?.reset_write(EPOCH, epoch.to_string().as_bytes(), 32)?;
    Ok(())
}

pub(super) fn lock(root: &Path) -> Result<PrivateLock, AccountError> {
    Ok(PrivateDirectory::open(root)?.lock("active-account.lock", Duration::from_secs(1))?)
}
