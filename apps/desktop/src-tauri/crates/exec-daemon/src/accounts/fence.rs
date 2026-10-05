//! User-private durable account epoch, written before secure-store publication.
use exec_domain::auth_session::AccountError;
use std::fs::{File, OpenOptions};
use std::io::{Read, Write};
use std::os::fd::AsRawFd;
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
use std::path::Path;
use std::time::{Duration, Instant};

const EPOCH: &str = "active-account.epoch";

pub(super) fn read(root: &Path) -> Result<u64, AccountError> {
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW)
        .open(root.join(EPOCH))
        .map_err(|_| AccountError::Unavailable)?;
    let metadata = file.metadata().map_err(|_| AccountError::Unavailable)?;
    if !metadata.is_file()
        || metadata.len() > 32
        || metadata.mode() & 0o077 != 0
        || metadata.uid() != unsafe { libc::geteuid() }
    {
        return Err(AccountError::Invalid);
    }
    let mut text = String::new();
    file.take(33)
        .read_to_string(&mut text)
        .map_err(|_| AccountError::Unavailable)?;
    text.parse::<u64>().map_err(|_| AccountError::Invalid)
}

pub(super) fn write(root: &Path, epoch: u64) -> Result<(), AccountError> {
    let temporary = root.join(format!(".account-{}.tmp", uuid::Uuid::new_v4()));
    let result = (|| {
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW)
            .open(&temporary)
            .map_err(|_| AccountError::Unavailable)?;
        file.write_all(epoch.to_string().as_bytes())
            .map_err(|_| AccountError::Unavailable)?;
        file.sync_all().map_err(|_| AccountError::Unavailable)?;
        std::fs::rename(&temporary, root.join(EPOCH)).map_err(|_| AccountError::Unavailable)?;
        File::open(root)
            .and_then(|dir| dir.sync_all())
            .map_err(|_| AccountError::Unavailable)
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(temporary);
    }
    result
}

pub(super) fn lock(root: &Path) -> Result<File, AccountError> {
    std::fs::create_dir_all(root).map_err(|_| AccountError::Unavailable)?;
    let file = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW)
        .open(root.join("active-account.lock"))
        .map_err(|_| AccountError::Unavailable)?;
    let deadline = Instant::now() + Duration::from_secs(1);
    loop {
        if unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } == 0 {
            return Ok(file);
        }
        if Instant::now() >= deadline {
            return Err(AccountError::Unavailable);
        }
        std::thread::sleep(Duration::from_millis(10));
    }
}
