use super::*;

// ---------------------------------------------------------------------------
// Executable resolution
// ---------------------------------------------------------------------------

/// Canonicalize and confirm the target is a runnable regular file.
///
/// Canonicalization matters twice: it resolves the symlink that nearly every
/// version manager uses, and it gives the probe and the launch the same identity
/// for the same binary so the probe cache cannot be fooled by two spellings of
/// one path.
pub fn canonical_executable(path: &Path) -> Option<PathBuf> {
    let canonical = std::fs::canonicalize(path).ok()?;
    is_executable_file(&canonical).then_some(canonical)
}

#[cfg(unix)]
pub fn is_executable_file(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    std::fs::metadata(path)
        .map(|metadata| metadata.is_file() && metadata.permissions().mode() & 0o111 != 0)
        .unwrap_or(false)
}

#[cfg(not(unix))]
fn is_executable_file(path: &Path) -> bool {
    path.is_file()
}

/// Identity of a binary for probe-cache purposes.
///
/// Path alone is not enough: upgrading a CLI in place must invalidate its cached
/// version. Size and modification time are cheap, and being wrong only costs one
/// extra probe.
pub fn binary_identity(path: &Path) -> Option<String> {
    let metadata = std::fs::metadata(path).ok()?;
    let modified = metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|elapsed| elapsed.as_secs())
        .unwrap_or(0);
    Some(format!(
        "{}|{}|{}",
        path.display(),
        metadata.len(),
        modified
    ))
}
