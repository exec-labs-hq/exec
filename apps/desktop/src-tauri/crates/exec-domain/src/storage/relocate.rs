//! Crash-safe relocation between storage roots exclusively owned by Exec.

use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::Path;
use std::time::{Duration, Instant};

use sha2::{Digest, Sha256};

const COPY_BUFFER_BYTES: usize = 1024 * 1024;

pub(crate) fn relocate_directory(
    source: &Path,
    destination: &Path,
    started: Instant,
    budget: Duration,
) -> Result<(), String> {
    if !source.exists() {
        return Ok(());
    }
    if started.elapsed() >= budget {
        return Ok(());
    }
    fs::create_dir_all(destination).map_err(|error| error.to_string())?;
    for entry in fs::read_dir(source).map_err(|error| error.to_string())? {
        if started.elapsed() >= budget {
            return Ok(());
        }
        let entry = entry.map_err(|error| error.to_string())?;
        let source_path = entry.path();
        let destination_path = destination.join(entry.file_name());
        let metadata = fs::symlink_metadata(&source_path).map_err(|error| error.to_string())?;
        if metadata.file_type().is_symlink() {
            return Err("storage relocation refuses symbolic links".into());
        }
        if metadata.is_dir() {
            relocate_directory(&source_path, &destination_path, started, budget)?;
            remove_if_empty(&source_path)?;
            continue;
        }
        if !metadata.is_file() {
            continue;
        }
        relocate_file(&source_path, &destination_path, started, budget)?;
    }
    remove_if_empty(source)
}

fn relocate_file(
    source: &Path,
    destination: &Path,
    started: Instant,
    budget: Duration,
) -> Result<(), String> {
    if destination.exists() {
        if file_identity(source)? != file_identity(destination)? {
            return Err("storage relocation found conflicting destination bytes".into());
        }
        fs::remove_file(source).map_err(|error| error.to_string())?;
        return Ok(());
    }
    let temporary =
        destination.with_extension(format!("{}.relocating", uuid::Uuid::new_v4().simple()));
    let result = (|| -> Result<bool, String> {
        let mut input = File::open(source).map_err(|error| error.to_string())?;
        let mut output = OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&temporary)
            .map_err(|error| error.to_string())?;
        let mut buffer = vec![0_u8; COPY_BUFFER_BYTES];
        loop {
            if started.elapsed() >= budget {
                return Ok(false);
            }
            let count = input.read(&mut buffer).map_err(|error| error.to_string())?;
            if count == 0 {
                break;
            }
            output
                .write_all(&buffer[..count])
                .map_err(|error| error.to_string())?;
        }
        output.sync_all().map_err(|error| error.to_string())?;
        if file_identity(source)? != file_identity(&temporary)? {
            return Err("storage relocation verification failed".into());
        }
        fs::rename(&temporary, destination).map_err(|error| error.to_string())?;
        if let Some(parent) = destination.parent() {
            if let Ok(directory) = File::open(parent) {
                let _ = directory.sync_all();
            }
        }
        fs::remove_file(source).map_err(|error| error.to_string())?;
        Ok(true)
    })();
    if !matches!(result, Ok(true)) {
        let _ = fs::remove_file(&temporary);
    }
    result.map(|_| ())
}

/// Copy and verify one file without removing the source. Database-backed
/// migrations use this so they can commit the destination path before the old
/// bytes are retired.
pub(crate) fn copy_verified_preserving_source(
    source: &Path,
    destination: &Path,
    started: Instant,
    budget: Duration,
) -> Result<bool, String> {
    if destination.exists() {
        return file_identity(source).and_then(|source_identity| {
            (file_identity(destination)? == source_identity)
                .then_some(true)
                .ok_or_else(|| "storage relocation found conflicting destination bytes".into())
        });
    }
    let parent = destination
        .parent()
        .ok_or_else(|| "storage relocation destination has no parent".to_string())?;
    fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    let temporary =
        destination.with_extension(format!("{}.relocating", uuid::Uuid::new_v4().simple()));
    let result = (|| -> Result<bool, String> {
        let mut input = File::open(source).map_err(|error| error.to_string())?;
        let mut output = OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&temporary)
            .map_err(|error| error.to_string())?;
        let mut buffer = vec![0_u8; COPY_BUFFER_BYTES];
        loop {
            if started.elapsed() >= budget {
                return Ok(false);
            }
            let count = input.read(&mut buffer).map_err(|error| error.to_string())?;
            if count == 0 {
                break;
            }
            output
                .write_all(&buffer[..count])
                .map_err(|error| error.to_string())?;
        }
        output.sync_all().map_err(|error| error.to_string())?;
        if file_identity(source)? != file_identity(&temporary)? {
            return Err("storage relocation verification failed".into());
        }
        fs::rename(&temporary, destination).map_err(|error| error.to_string())?;
        Ok(true)
    })();
    if !matches!(result, Ok(true)) {
        let _ = fs::remove_file(&temporary);
    }
    result
}

fn file_identity(path: &Path) -> Result<(u64, [u8; 32]), String> {
    let mut file = File::open(path).map_err(|error| error.to_string())?;
    let byte_count = file.metadata().map_err(|error| error.to_string())?.len();
    let mut digest = Sha256::new();
    let mut buffer = vec![0_u8; COPY_BUFFER_BYTES];
    loop {
        let count = file.read(&mut buffer).map_err(|error| error.to_string())?;
        if count == 0 {
            break;
        }
        digest.update(&buffer[..count]);
    }
    Ok((byte_count, digest.finalize().into()))
}

fn remove_if_empty(path: &Path) -> Result<(), String> {
    if path.exists()
        && fs::read_dir(path)
            .map_err(|error| error.to_string())?
            .next()
            .is_none()
    {
        fs::remove_dir(path).map_err(|error| error.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn relocation_is_verified_and_idempotent() {
        let root = std::env::temp_dir().join(format!("exec-relocate-{}", uuid::Uuid::new_v4()));
        let source = root.join("old");
        let destination = root.join("new");
        fs::create_dir_all(source.join("nested")).unwrap();
        fs::write(source.join("nested/data"), b"durable").unwrap();
        relocate_directory(
            &source,
            &destination,
            Instant::now(),
            Duration::from_secs(2),
        )
        .unwrap();
        assert_eq!(
            fs::read(destination.join("nested/data")).unwrap(),
            b"durable"
        );
        assert!(!source.exists());
        relocate_directory(
            &source,
            &destination,
            Instant::now(),
            Duration::from_secs(2),
        )
        .unwrap();
        fs::remove_dir_all(root).unwrap();
    }
}
