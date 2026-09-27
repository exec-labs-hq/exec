//! Bounded and durable filesystem primitives for Exec-owned data.

use super::*;

// --- helpers -----------------------------------------------------------------

pub fn to_hex(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        out.push_str(&format!("{byte:02x}"));
    }
    out
}

pub fn digest_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    to_hex(&hasher.finalize())
}

/// A slug that only ever forms one path segment.
pub fn valid_slug(slug: &str) -> bool {
    !slug.is_empty()
        && slug.len() <= 200
        && slug
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

/// A logical path that stays a relative, forward-only path under the revision
/// directory. Rejects absolute paths, `..`, and anything but safe segments.
pub fn valid_logical_path(path: &str) -> bool {
    if path.is_empty() || path.len() > MAX_LOGICAL_PATH_BYTES || path.starts_with('/') {
        return false;
    }
    let mut segments = 0;
    for component in Path::new(path).components() {
        match component {
            Component::Normal(part) => {
                segments += 1;
                let ok = part
                    .to_str()
                    .map(|s| {
                        !s.is_empty()
                            && s.chars().all(|c| {
                                c.is_ascii_alphanumeric() || c == '.' || c == '_' || c == '-'
                            })
                    })
                    .unwrap_or(false);
                if !ok {
                    return false;
                }
            }
            _ => return false, // RootDir, CurDir, ParentDir, Prefix all rejected
        }
    }
    segments > 0
}

pub fn fsync_dir(path: &Path) -> io::Result<()> {
    File::open(path)?.sync_all()
}

pub fn write_file_synced(path: &Path, contents: &[u8]) -> io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let mut file = File::create(path)?;
    file.write_all(contents)?;
    file.sync_all()
}

/// Atomically replace one regular file and make the replacement durable before
/// reporting success. The unique sibling staging name avoids collisions between
/// independent windows scaffolding the same repository.
pub fn replace_file_atomic(path: &Path, contents: &[u8]) -> io::Result<()> {
    let parent = path
        .parent()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "path has no parent"))?;
    fs::create_dir_all(parent)?;
    let temporary = parent.join(format!(".exec-{}.tmp", Uuid::new_v4()));
    let result = (|| -> io::Result<()> {
        write_file_synced(&temporary, contents)?;
        fs::rename(&temporary, path)?;
        fsync_dir(parent)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    result
}

pub fn read_bounded(path: &Path, limit: u64) -> io::Result<Vec<u8>> {
    let metadata = fs::metadata(path)?;
    if metadata.len() > limit {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "file is too large",
        ));
    }
    let mut bytes = Vec::with_capacity(metadata.len() as usize);
    File::open(path)?.take(limit + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > limit {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "file is too large",
        ));
    }
    Ok(bytes)
}
