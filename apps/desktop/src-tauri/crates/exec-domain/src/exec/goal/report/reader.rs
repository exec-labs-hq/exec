use std::path::Path;

use super::paths::{descend, refuse, split_components};
use super::MAX_REPORT_BYTES;

/// The state of a bounded report read without exposing filesystem paths.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum ReportRead {
    Available(String),
    NotWritten,
    TooLarge,
}

/// Read one Goal Run report inside a repository root, with a strict byte bound.
pub fn read(root: &Path, relative: &str) -> Result<String, std::io::Error> {
    match read_state(root, relative)? {
        ReportRead::Available(contents) => Ok(contents),
        ReportRead::NotWritten => Err(std::io::Error::new(
            std::io::ErrorKind::NotFound,
            "report has not been written",
        )),
        ReportRead::TooLarge => Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "report exceeds its bound",
        )),
    }
}

/// Read a report and retain its absence or size state for the domain facade.
pub(crate) fn read_state(root: &Path, relative: &str) -> Result<ReportRead, std::io::Error> {
    use std::io::Read;

    let components = split_components(relative).ok_or_else(|| refuse("invalid report path"))?;
    let (name, parents) = components
        .split_last()
        .ok_or_else(|| refuse("invalid report path"))?;
    let directory = match descend(root, parents, false) {
        Ok(directory) => directory,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(ReportRead::NotWritten);
        }
        Err(error) => return Err(error),
    };
    let file = match directory.open_file(name) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(ReportRead::NotWritten);
        }
        Err(error) => return Err(error),
    };
    let metadata = file.metadata()?;
    if !metadata.is_file() {
        return Err(refuse("the report is not a regular file"));
    }
    if metadata.len() > MAX_REPORT_BYTES as u64 {
        return Ok(ReportRead::TooLarge);
    }
    let mut buffer = Vec::with_capacity(metadata.len() as usize);
    file.take(MAX_REPORT_BYTES as u64 + 1)
        .read_to_end(&mut buffer)?;
    if buffer.len() > MAX_REPORT_BYTES {
        return Ok(ReportRead::TooLarge);
    }
    String::from_utf8(buffer)
        .map(ReportRead::Available)
        .map_err(|_| std::io::Error::new(std::io::ErrorKind::InvalidData, "report is not text"))
}

/// Read a committed report from a repository object store.
#[allow(dead_code)] // M3 moves the committed-report reader's callers here.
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
