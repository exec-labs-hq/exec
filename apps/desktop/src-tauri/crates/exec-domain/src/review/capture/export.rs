//! Internal component of workspace-review input capture.

use std::path::Path;

use crate::git::TreeEntry;
use crate::operation::policy;
use crate::operation::process::{self, ProcessSpec};

use super::{budget, CaptureRefusal};

/// Check the captured input against every size ceiling before writing a byte.
///
/// Order matters. Sizes come from the tree's own object entries, so an input
/// that is too large is refused without first consuming the disk the ceiling
/// exists to protect.
pub fn enforce_input_budgets(
    entries: &[TreeEntry],
    changed_paths: usize,
    reviewer_count: u64,
) -> Result<u64, CaptureRefusal> {
    if changed_paths > budget::CHANGED_PATHS {
        return Err(CaptureRefusal::InputTooLarge);
    }
    let mut source_bytes: u64 = 0;
    for entry in entries {
        if entry.size > budget::FILE_BYTES {
            return Err(CaptureRefusal::InputTooLarge);
        }
        source_bytes = source_bytes.saturating_add(entry.size);
    }
    if source_bytes > budget::SOURCE_BYTES {
        return Err(CaptureRefusal::InputTooLarge);
    }
    let batch_bytes = source_bytes.saturating_mul(reviewer_count.max(1));
    if batch_bytes > budget::BATCH_BYTES {
        return Err(CaptureRefusal::InputTooLarge);
    }
    Ok(batch_bytes)
}

/// Copy one prepared source directory for an additional reviewer.
///
/// Per-run directories are intentional: ordinary harness scratch writes inside
/// an assigned working directory must not change the source another reviewer is
/// reading. Copy-on-write avoids paying three physical copies for that
/// isolation, and the plain copy is the correct answer on any filesystem that
/// cannot clone.
pub async fn clone_directory(source: &Path, destination: &Path) -> Result<(), CaptureRefusal> {
    if let Some(parent) = destination.parent() {
        std::fs::create_dir_all(parent).map_err(|_| CaptureRefusal::Failed)?;
    }
    // `cp -R` copies *into* an existing destination, so the destination must
    // not exist yet or the export lands one directory deeper than intended.
    let _ = std::fs::remove_dir_all(destination);
    for flags in [
        // `-c` clones on APFS: constant time, no second physical copy.
        ["-c", "-R"].as_slice(),
        ["-R"].as_slice(),
    ] {
        // Built as one vector on purpose. `ProcessSpec::args` replaces the
        // argument list rather than appending to it, so calling it twice would
        // silently drop these flags and invoke a bare two-path copy.
        let mut arguments: Vec<std::ffi::OsString> =
            flags.iter().map(std::ffi::OsString::from).collect();
        arguments.push(source.as_os_str().to_owned());
        arguments.push(destination.as_os_str().to_owned());
        if process::run(
            ProcessSpec::new("/bin/cp", policy::REVIEW_EXPORT).args(arguments),
            None,
        )
        .await
        .is_ok()
        {
            return Ok(());
        }
        // A partial copy is not a source anyone may review, so the failed
        // attempt is erased before the fallback tries again.
        let _ = std::fs::remove_dir_all(destination);
    }
    Err(CaptureRefusal::Failed)
}

/// Write a file a reviewer is meant to read and not edit.
///
/// Read-only permissions are a guard rail against an accidental edit, not a
/// security control: the same operating-system user can always remove them.
/// They exist so a reviewer that ignores its instructions fails loudly instead
/// of quietly rewriting the input it was asked to describe.
pub fn write_read_only(path: &Path, contents: &[u8]) -> Result<(), CaptureRefusal> {
    std::fs::write(path, contents).map_err(|_| CaptureRefusal::Failed)?;
    let mut permissions = std::fs::metadata(path)
        .map_err(|_| CaptureRefusal::Failed)?
        .permissions();
    permissions.set_readonly(true);
    std::fs::set_permissions(path, permissions).map_err(|_| CaptureRefusal::Failed)
}
