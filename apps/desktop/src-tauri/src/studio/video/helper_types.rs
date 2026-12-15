//! Types, per-mode deadlines, and binary resolution for `exec-media`.

use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock};
use std::time::{Duration, Instant};

use exec_domain::operation::process::ChildProcessRegistry;
use serde::{Deserialize, Serialize};
use tokio::sync::{OwnedSemaphorePermit, Semaphore};

use super::helper_io::{MAX_STDERR_TAIL_BYTES, MAX_STDOUT_LINE_BYTES};
use super::job::cancel::{CancelToken, DEFAULT_CANCEL_GRACE};

pub const HELPER_MINIMAL_PATH: &str = "/usr/bin:/bin:/usr/sbin:/sbin";
pub const LIGHT_HELPER_CONCURRENCY: usize = 4;

static GLOBAL_LIGHT_SEMAPHORE: LazyLock<Arc<Semaphore>> =
    LazyLock::new(|| Arc::new(Semaphore::new(LIGHT_HELPER_CONCURRENCY)));
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HelperMode {
    Probe,
    Derive,
    Frame,
    AudioExtract,
    Check,
    Capture,
    Export,
    Bounce,
}

impl HelperMode {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Probe => "probe",
            Self::Derive => "derive",
            Self::Frame => "frame",
            Self::AudioExtract => "audio-extract",
            Self::Check => "check",
            Self::Capture => "capture",
            Self::Export => "export",
            Self::Bounce => "bounce",
        }
    }

    pub fn default_deadline(&self) -> Duration {
        match self {
            Self::Probe | Self::Frame => Duration::from_secs(15),
            Self::Derive | Self::AudioExtract => Duration::from_secs(120),
            Self::Check => Duration::from_secs(60),
            Self::Capture => Duration::from_secs(600),
            Self::Export => Duration::from_secs(1800),
            Self::Bounce => Duration::from_secs(300),
        }
    }

    pub fn is_light(&self) -> bool {
        matches!(self, Self::Probe | Self::Frame | Self::AudioExtract)
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
pub struct HelperProgress {
    pub event: String,
    pub phase: String,
    pub pct: u8,
}

#[derive(Clone, Debug)]
pub struct HelperConfig {
    pub executable: PathBuf,
    pub app_data_dir: PathBuf,
    pub deadline_override: Option<Duration>,
    pub cancel_grace: Duration,
    pub stdout_line_cap: usize,
    pub stderr_tail_cap: usize,
    pub process_registry: Arc<ChildProcessRegistry>,
    pub light_semaphore: Arc<Semaphore>,
}

impl HelperConfig {
    pub fn new(executable: PathBuf, app_data_dir: PathBuf) -> Self {
        Self {
            executable,
            app_data_dir,
            deadline_override: None,
            cancel_grace: DEFAULT_CANCEL_GRACE,
            stdout_line_cap: MAX_STDOUT_LINE_BYTES,
            stderr_tail_cap: MAX_STDERR_TAIL_BYTES,
            process_registry: ChildProcessRegistry::global(),
            light_semaphore: GLOBAL_LIGHT_SEMAPHORE.clone(),
        }
    }
}

pub(super) async fn acquire_light_permit(
    config: &HelperConfig,
    mode: HelperMode,
    cancel: &CancelToken,
    deadline: Duration,
) -> Result<(Option<OwnedSemaphorePermit>, Duration), HelperError> {
    if !mode.is_light() {
        return Ok((None, deadline));
    }
    if deadline.is_zero() {
        return Err(HelperError::DeadlineExceeded {
            mode,
            deadline,
            stderr_tail: String::new(),
        });
    }
    let started = Instant::now();
    let sem = config.light_semaphore.clone();
    tokio::select! {
        biased;
        () = cancel.cancelled() => Err(HelperError::Cancelled {
            stderr_tail: String::new(),
        }),
        () = tokio::time::sleep(deadline) => Err(HelperError::DeadlineExceeded {
            mode,
            deadline,
            stderr_tail: String::new(),
        }),
        permit = sem.acquire_owned() => {
            let permit = permit.map_err(|_| HelperError::Unavailable("Helper queue closed.".into()))?;
            let remaining = deadline.saturating_sub(started.elapsed());
            if remaining.is_zero() {
                return Err(HelperError::DeadlineExceeded {
                    mode,
                    deadline,
                    stderr_tail: String::new(),
                });
            }
            Ok((Some(permit), remaining))
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HelperSuccess {
    pub result: serde_json::Value,
    pub stderr_tail: String,
    pub stderr_truncated: bool,
}

#[derive(Debug, PartialEq, Eq)]
pub enum HelperError {
    InvalidJobId,
    Unavailable(String),
    Io(String),
    Cancelled {
        stderr_tail: String,
    },
    DeadlineExceeded {
        mode: HelperMode,
        deadline: Duration,
        stderr_tail: String,
    },
    StdoutLineLimitExceeded {
        limit: usize,
        stderr_tail: String,
    },
    HelperReported {
        code: String,
        message: String,
        exit_code: Option<i32>,
        stderr_tail: String,
    },
    InvalidResult {
        message: String,
        stderr_tail: String,
    },
    ProcessFailed {
        exit_code: Option<i32>,
        stderr_tail: String,
    },
}

pub fn resolve_helper_binary() -> Result<PathBuf, HelperError> {
    if let Ok(exe) = std::env::current_exe() {
        if let Some(bundled) = bundled_helper_for_exe(&exe) {
            return Ok(bundled);
        }
    }
    let dev_candidate = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("resources/exec-media.app/Contents/MacOS/exec-media");
    if is_regular_file(&dev_candidate) {
        return Ok(dev_candidate);
    }
    Err(HelperError::Unavailable(
        "Media processing is unavailable in this build.".into(),
    ))
}

fn bundled_helper_for_exe(exe: &Path) -> Option<PathBuf> {
    let macos = exe
        .parent()
        .filter(|dir| dir.file_name().is_some_and(|name| name == "MacOS"))?;
    let contents = macos.parent()?;
    let bundled = contents.join("Helpers/exec-media.app/Contents/MacOS/exec-media");
    is_regular_file(&bundled).then_some(bundled)
}

fn is_regular_file(path: &Path) -> bool {
    path.symlink_metadata()
        .is_ok_and(|meta| meta.is_file() && !meta.file_type().is_symlink())
}

pub(crate) fn interpret_exit(
    result_path: &Path,
    exit_code: Option<i32>,
    was_cancelled: bool,
    stderr_tail: String,
    stderr_truncated: bool,
) -> Result<HelperSuccess, HelperError> {
    let parsed = super::helper_fs::read_result_file(result_path);
    if exit_code == Some(0) {
        let value = parsed.map_err(|err| HelperError::InvalidResult {
            message: err.to_string(),
            stderr_tail: stderr_tail.clone(),
        })?;
        if value.get("ok").and_then(serde_json::Value::as_bool) != Some(true) {
            return Err(HelperError::InvalidResult {
                message: "media result omitted ok=true".into(),
                stderr_tail,
            });
        }
        return Ok(HelperSuccess {
            result: value,
            stderr_tail,
            stderr_truncated,
        });
    }
    if let Ok(value) = parsed {
        if value.get("ok").and_then(serde_json::Value::as_bool) == Some(false) {
            let code = value
                .get("code")
                .and_then(serde_json::Value::as_str)
                .unwrap_or("internal")
                .to_owned();
            if code == "cancelled" {
                return Err(HelperError::Cancelled { stderr_tail });
            }
            let message = value
                .get("message")
                .and_then(serde_json::Value::as_str)
                .unwrap_or("The operation failed.")
                .to_owned();
            return Err(HelperError::HelperReported {
                code,
                message,
                exit_code,
                stderr_tail,
            });
        }
    }
    if exit_code == Some(4) || was_cancelled {
        return Err(HelperError::Cancelled { stderr_tail });
    }
    Err(HelperError::ProcessFailed {
        exit_code,
        stderr_tail,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bundled_helper_for_exe_uses_helpers_directory_only() {
        let dir = tempfile::tempdir().unwrap();
        let contents = dir.path().join("Exec.app/Contents");
        let exe = contents.join("MacOS/Exec");
        std::fs::create_dir_all(exe.parent().unwrap()).unwrap();
        let legacy = contents.join("Resources/exec-media.app/Contents/MacOS/exec-media");
        std::fs::create_dir_all(legacy.parent().unwrap()).unwrap();
        std::fs::write(&legacy, b"").unwrap();
        assert_eq!(bundled_helper_for_exe(&exe), None);

        let helper = contents.join("Helpers/exec-media.app/Contents/MacOS/exec-media");
        std::fs::create_dir_all(helper.parent().unwrap()).unwrap();
        std::fs::write(&helper, b"").unwrap();
        assert_eq!(bundled_helper_for_exe(&exe), Some(helper));
    }
}
