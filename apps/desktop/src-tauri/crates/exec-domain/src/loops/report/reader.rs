use std::path::Path;

use super::paths::{descend, refuse, split_components};
use super::MAX_REPORT_BYTES;

/// Read one Run's report from inside a root, bounded.
///
/// The writer bounds what Exec produces, but the file lives in a repository
/// anybody may commit to, so the reader bounds again. A report larger than the
/// bound is refused rather than streamed into memory: the caller turns that into
/// a state a person can see.
pub fn read(root: &Path, relative: &str) -> Result<String, std::io::Error> {
    use std::io::Read;
    let components = split_components(relative).ok_or_else(|| refuse("invalid report path"))?;
    let (name, parents) = components
        .split_last()
        .ok_or_else(|| refuse("invalid report path"))?;
    let directory = descend(root, parents, false)?;
    let file = directory.open_file(name)?;
    let metadata = file.metadata()?;
    if !metadata.is_file() {
        return Err(refuse("the report is not a file"));
    }
    if metadata.len() > MAX_REPORT_BYTES as u64 {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "report exceeds its bound",
        ));
    }
    // Bounded even if the file grew between the check and the read.
    let mut buffer = Vec::with_capacity(metadata.len() as usize);
    file.take(MAX_REPORT_BYTES as u64 + 1)
        .read_to_end(&mut buffer)?;
    if buffer.len() > MAX_REPORT_BYTES {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "report exceeds its bound",
        ));
    }
    String::from_utf8(buffer)
        .map_err(|_| std::io::Error::new(std::io::ErrorKind::InvalidData, "report is not text"))
}

/// Read a report out of the repository's object store.
///
/// This is the copy that survives the workspace. Once a Run's report is
/// committed on its own branch, the directory it was written in can be
/// reclaimed without losing it, and a person can still open it afterwards.
///
/// `commit` has already been validated as a plain object name by the store, and
/// the path is derived from validated ids, so nothing here can be read as an
/// option or a revision expression. Output is bounded by the same limit the
/// writer and the file reader use.
pub async fn read_committed(repository: &Path, commit: &str, relative: &str) -> Option<String> {
    if commit.len() != 40
        || !commit
            .chars()
            .all(|character| character.is_ascii_hexdigit())
    {
        return None;
    }
    split_components(relative)?;
    let output = crate::operation::process::run(
        crate::operation::process::ProcessSpec::new("git", crate::operation::policy::FINITE_GIT)
            .args([
                std::ffi::OsString::from("-C"),
                repository.as_os_str().to_owned(),
                "show".into(),
                format!("{commit}:{relative}").into(),
            ])
            .env("GIT_TERMINAL_PROMPT", "0")
            .output_limit_bytes(MAX_REPORT_BYTES),
        None,
    )
    .await
    .ok()?;
    if output.exit_code != Some(0) || output.stdout_truncated || output.stdout.is_empty() {
        return None;
    }
    Some(output.stdout)
}
