use std::fs::{self, File, OpenOptions};
use std::io::Write;
use std::path::Path;

pub(super) const MAX_REPLY_BYTES: usize = 64 * 1024;

pub(super) fn read_regular_file(path: &Path, max_bytes: u64) -> Result<Vec<u8>, std::io::Error> {
    let metadata = fs::symlink_metadata(path)?;
    if metadata.file_type().is_symlink() || !metadata.is_file() || metadata.len() > max_bytes {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "invalid file",
        ));
    }
    fs::read(path)
}

pub(super) fn write_reply(directory: &Path, id: &str, reply: &[u8]) -> Result<(), ()> {
    if reply.len() > MAX_REPLY_BYTES || !valid_id(id) {
        return Err(());
    }
    let inbox = directory.join("inbox");
    let metadata = fs::symlink_metadata(&inbox).map_err(|_| ())?;
    if metadata.file_type().is_symlink() || !metadata.is_dir() {
        return Err(());
    }
    let temporary = inbox.join(format!(".{id}.{}.tmp", uuid::Uuid::new_v4()));
    let final_path = inbox.join(format!("{id}.json"));
    let mut file = OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(&temporary)
        .map_err(|_| ())?;
    let result = (|| {
        file.write_all(reply).map_err(|_| ())?;
        file.sync_all().map_err(|_| ())?;
        fs::rename(&temporary, &final_path).map_err(|_| ())?;
        #[cfg(unix)]
        let _ = File::open(&inbox).and_then(|file| file.sync_all());
        Ok(())
    })();
    drop(file);
    if result.is_err() {
        let _ = fs::remove_file(temporary);
    }
    result
}

pub(super) fn discard(path: &Path) -> Result<(), ()> {
    let metadata = fs::symlink_metadata(path).map_err(|_| ())?;
    if metadata.file_type().is_symlink() || !metadata.is_file() {
        return Err(());
    }
    fs::remove_file(path).map_err(|_| ())
}

pub(super) fn valid_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
}
