//! Video job state machine and persisted `state.json`.

use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

pub const STATE_FILE_NAME: &str = "state.json";
pub const BUSY_EXPORT_MESSAGE: &str = "An export is already running.";
const MAX_STATE_FILE_BYTES: usize = 16 * 1024;
const MAX_CLIP_LABEL_CHARS: usize = 80;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum JobErrorCode {
    Busy,
    AgentBusy,
    InvalidRequest,
    PathDenied,
    UnsupportedFormat,
    NoVideoTrack,
    CorruptMedia,
    DiskFull,
    NotEnoughMemory,
    WebkitFailed,
    ExportFailed,
    Cancelled,
    Timeout,
    Internal,
}

impl JobErrorCode {
    pub fn from_helper_code(code: &str) -> Self {
        match code {
            "busy" => Self::Busy,
            "agent_busy" => Self::AgentBusy,
            "invalid_request" => Self::InvalidRequest,
            "path_denied" => Self::PathDenied,
            "unsupported_format" => Self::UnsupportedFormat,
            "no_video_track" => Self::NoVideoTrack,
            "corrupt_media" => Self::CorruptMedia,
            "disk_full" => Self::DiskFull,
            "not_enough_memory" => Self::NotEnoughMemory,
            "webkit_failed" => Self::WebkitFailed,
            "export_failed" => Self::ExportFailed,
            "cancelled" => Self::Cancelled,
            "timeout" => Self::Timeout,
            _ => Self::Internal,
        }
    }

    pub fn user_message(&self) -> &'static str {
        match self {
            Self::Busy => "Another render is running. Wait for it or cancel it.",
            Self::AgentBusy => "The agent is still editing the timeline.",
            Self::InvalidRequest => "The video request could not be processed.",
            Self::PathDenied => "That media file could not be accessed.",
            Self::UnsupportedFormat => {
                "Exec can't read this video format. Convert it to MP4 or MOV and add it again."
            }
            Self::NoVideoTrack => "This file does not contain a video track.",
            Self::CorruptMedia => "A clip could not be read. Replace it and try again.",
            Self::DiskFull => "Not enough free space to save the video.",
            Self::NotEnoughMemory => {
                "Not enough free memory to export. Close other apps and try again."
            }
            Self::WebkitFailed => "Motion graphics could not be rendered. Try again.",
            Self::ExportFailed | Self::Internal => "The video could not be saved. Try again.",
            Self::Cancelled => "Export cancelled.",
            Self::Timeout => "The video operation took too long. Try again.",
        }
    }
}

pub fn corrupt_media_message(raw_clip_name: &str) -> String {
    let cleaned: String = raw_clip_name
        .replace('\u{2014}', "-")
        .chars()
        .filter(|c| !c.is_control())
        .collect::<String>()
        .trim()
        .chars()
        .take(MAX_CLIP_LABEL_CHARS)
        .collect();
    let label = if cleaned.is_empty() {
        "clip"
    } else {
        cleaned.as_str()
    };
    format!("A clip could not be read: {label}. Replace it and try again.")
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", content = "code", rename_all = "snake_case")]
pub enum JobState {
    Idle,
    Preparing,
    Capturing,
    Encoding,
    Verifying,
    Saving,
    Done,
    Cancelling,
    Cancelled,
    Failed(JobErrorCode),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct InvalidTransition {
    pub from: JobState,
    pub to: JobState,
}

impl JobState {
    pub fn wire_name(&self) -> &'static str {
        match self {
            Self::Idle => "idle",
            Self::Preparing => "preparing",
            Self::Capturing => "capturing",
            Self::Encoding => "encoding",
            Self::Verifying => "verifying",
            Self::Saving => "saving",
            Self::Done => "done",
            Self::Cancelling => "cancelling",
            Self::Cancelled => "cancelled",
            Self::Failed(_) => "failed",
        }
    }

    pub fn is_terminal(&self) -> bool {
        matches!(self, Self::Done | Self::Cancelled | Self::Failed(_))
    }

    pub fn is_active(&self) -> bool {
        !self.is_terminal() && *self != Self::Idle
    }

    pub fn can_transition_to(&self, next: &JobState) -> bool {
        if self.is_terminal() {
            return false;
        }
        if matches!(next, Self::Failed(_)) {
            return true;
        }
        match (self, next) {
            (Self::Cancelling, Self::Cancelled) => true,
            (Self::Cancelling, _) => false,
            (_, Self::Cancelling) => true,
            (Self::Idle, Self::Preparing) => true,
            (Self::Preparing, Self::Capturing | Self::Encoding) => true,
            (Self::Capturing, Self::Encoding) => true,
            (Self::Encoding, Self::Verifying) => true,
            (Self::Verifying, Self::Saving) => true,
            (Self::Saving, Self::Done) => true,
            _ => false,
        }
    }

    pub fn transition(&mut self, next: JobState) -> Result<(), InvalidTransition> {
        if !self.can_transition_to(&next) {
            return Err(InvalidTransition {
                from: *self,
                to: next,
            });
        }
        *self = next;
        Ok(())
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct PersistedJobState {
    pub v: u32,
    pub job_id: String,
    pub state: JobState,
    pub owner_pid: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub owner_start_tvsec: Option<u64>,
    pub child_pid: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub child_start_tvsec: Option<u64>,
    pub updated_at_ms: u64,
}

impl PersistedJobState {
    pub fn new(job_id: String, state: JobState, child_pid: Option<u32>) -> Self {
        let owner_pid = std::process::id();
        Self {
            v: 1,
            job_id,
            state,
            owner_pid,
            owner_start_tvsec: super::reaper::pid_start_tvsec(owner_pid),
            child_pid,
            child_start_tvsec: child_pid.and_then(super::reaper::pid_start_tvsec),
            updated_at_ms: now_ms(),
        }
    }
}

pub fn write_state_file(job_dir: &Path, state: &PersistedJobState) -> io::Result<()> {
    let bytes = serde_json::to_vec(state)
        .map_err(|err| io::Error::new(io::ErrorKind::InvalidInput, err))?;
    let tmp_path = job_dir.join(format!("{STATE_FILE_NAME}.tmp"));
    let final_path = job_dir.join(STATE_FILE_NAME);
    let _ = fs::remove_file(&tmp_path);
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC);
    }
    let mut file = options.open(&tmp_path)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        file.set_permissions(fs::Permissions::from_mode(0o600))?;
    }
    file.write_all(&bytes)?;
    file.flush()?;
    drop(file);
    fs::rename(&tmp_path, &final_path)
}

pub fn read_state_file(job_dir: &Path) -> io::Result<PersistedJobState> {
    let path = job_dir.join(STATE_FILE_NAME);
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC);
    }
    let file: File = options.open(&path)?;
    let meta = file.metadata()?;
    if !meta.is_file() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "state file is not a regular file",
        ));
    }
    let mut bytes = Vec::with_capacity((meta.len() as usize).min(MAX_STATE_FILE_BYTES));
    file.take(MAX_STATE_FILE_BYTES as u64 + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() > MAX_STATE_FILE_BYTES {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "state file exceeds size cap",
        ));
    }
    serde_json::from_slice(&bytes).map_err(|err| io::Error::new(io::ErrorKind::InvalidData, err))
}

pub(crate) fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |duration| duration.as_millis() as u64)
}
