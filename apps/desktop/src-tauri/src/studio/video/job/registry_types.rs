//! Snapshot, viewer-output, error, and native reveal metadata types for `JobRegistry`.
use std::collections::VecDeque;
use std::path::PathBuf;

use exec_domain::reliability::ServiceError;
use serde::{Deserialize, Serialize};

use super::cancel::CancelToken;
use super::state::{InvalidTransition, JobErrorCode, JobState};

pub const MAX_HISTORY: usize = 16;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RegistryError {
    Busy,
    InvalidJobId,
    NotFound,
    InvalidTransition(InvalidTransition),
}

impl RegistryError {
    pub fn to_service_error(self) -> ServiceError {
        match self {
            Self::Busy => ServiceError::new("busy", JobErrorCode::Busy.user_message(), true),
            Self::InvalidJobId => ServiceError::new(
                "invalid_arguments",
                JobErrorCode::InvalidRequest.user_message(),
                false,
            ),
            Self::NotFound => ServiceError::new("not_found", "Export job was not found.", false),
            Self::InvalidTransition(_) => {
                ServiceError::new("internal", JobErrorCode::Internal.user_message(), false)
            }
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportOutputInfo {
    pub handle: String,
    pub project_id: String,
    pub file_name: String,
    pub bytes: u64,
    pub duration_ms: u64,
    pub plan_hash: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub loudness: Option<f64>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportJobError {
    pub code: JobErrorCode,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stderr_tail: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RevealTarget {
    pub project_id: String,
    pub thread_id: String,
    pub local_epoch: u64,
    pub account_epoch: u64,
    pub output_path: PathBuf,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportEventPayload {
    pub job_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    pub state: &'static str,
    pub pct: u8,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<ExportJobError>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output: Option<ExportOutputInfo>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportStatusPayload {
    pub state: &'static str,
    pub pct: u8,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<ExportJobError>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output: Option<ExportOutputInfo>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct JobSnapshot {
    pub job_id: String,
    pub state: JobState,
    pub pct: u8,
    pub started_at_ms: u64,
    pub error: Option<ExportJobError>,
    pub output: Option<ExportOutputInfo>,
}

impl JobSnapshot {
    pub fn to_status_payload(&self) -> ExportStatusPayload {
        let error = match (&self.error, self.state) {
            (Some(err), _) => Some(err.clone()),
            (None, JobState::Failed(code)) => Some(ExportJobError {
                code,
                message: code.user_message().to_owned(),
                stderr_tail: None,
            }),
            _ => None,
        };
        ExportStatusPayload {
            state: self.state.wire_name(),
            pct: self.pct,
            error,
            output: self.output.clone(),
        }
    }

    pub fn to_event_payload(&self) -> ExportEventPayload {
        self.to_event_payload_for_project(self.output.as_ref().map(|out| out.project_id.clone()))
    }

    pub fn to_event_payload_for_project(&self, project_id: Option<String>) -> ExportEventPayload {
        let status = self.to_status_payload();
        ExportEventPayload {
            job_id: self.job_id.clone(),
            project_id,
            state: status.state,
            pct: status.pct,
            error: status.error,
            output: status.output,
        }
    }
}

pub(super) struct ArchivedJob {
    pub(super) local_epoch: Option<u64>,
    pub(super) project_id: Option<String>,
    pub(super) snapshot: JobSnapshot,
    pub(super) reveal: Option<RevealTarget>,
}

pub(super) struct ActiveHeavyJob {
    pub(super) job_id: String,
    pub(super) local_epoch: Option<u64>,
    pub(super) project_id: Option<String>,
    pub(super) run_id: Option<String>,
    pub(super) ephemeral: bool,
    pub(super) state: JobState,
    pub(super) pct: u8,
    pub(super) started_at_ms: u64,
    pub(super) cancel: CancelToken,
}

impl ActiveHeavyJob {
    pub(super) fn snapshot(&self) -> JobSnapshot {
        JobSnapshot {
            job_id: self.job_id.clone(),
            state: self.state,
            pct: self.pct,
            started_at_ms: self.started_at_ms,
            error: None,
            output: None,
        }
    }
}

#[derive(Default)]
pub(super) struct RegistryInner {
    pub(super) clear_epoch: u64,
    pub(super) active: Option<ActiveHeavyJob>,
    pub(super) history: VecDeque<ArchivedJob>,
}

fn epoch_matches(stored: Option<u64>, required: Option<u64>) -> bool {
    match required {
        None => true,
        Some(epoch) => stored == Some(epoch),
    }
}

impl RegistryInner {
    pub(super) fn clear(&mut self) {
        self.clear_epoch = self.clear_epoch.saturating_add(1);
        if let Some(active) = self.active.take() {
            active.cancel.cancel();
        }
        self.history.clear();
    }

    pub(super) fn archive(
        &mut self,
        local_epoch: Option<u64>,
        project_id: Option<String>,
        admitted_clear_epoch: u64,
        ephemeral: bool,
        snapshot: JobSnapshot,
        reveal: Option<RevealTarget>,
    ) {
        if ephemeral || admitted_clear_epoch != self.clear_epoch {
            return;
        }
        if self.history.len() >= MAX_HISTORY {
            self.history.pop_back();
        }
        let resolved_pid =
            project_id.or_else(|| snapshot.output.as_ref().map(|out| out.project_id.clone()));
        self.history.push_front(ArchivedJob {
            local_epoch,
            project_id: resolved_pid,
            snapshot,
            reveal,
        });
    }

    pub(super) fn cancel_matching(
        &mut self,
        job_id: &str,
        required_epoch: Option<u64>,
    ) -> Result<JobSnapshot, RegistryError> {
        let Some(active) = self
            .active
            .as_mut()
            .filter(|j| j.job_id == job_id && epoch_matches(j.local_epoch, required_epoch))
        else {
            return Err(RegistryError::NotFound);
        };
        active.cancel.cancel();
        if !active.state.is_terminal() && active.state != JobState::Cancelling {
            let _ = active.state.transition(JobState::Cancelling);
        }
        Ok(active.snapshot())
    }

    pub(super) fn status_matching(
        &self,
        job_id: &str,
        required_epoch: Option<u64>,
    ) -> Option<JobSnapshot> {
        if let Some(active) = self
            .active
            .as_ref()
            .filter(|j| j.job_id == job_id && epoch_matches(j.local_epoch, required_epoch))
        {
            return Some(active.snapshot());
        }
        self.history
            .iter()
            .find(|item| {
                item.snapshot.job_id == job_id && epoch_matches(item.local_epoch, required_epoch)
            })
            .map(|item| item.snapshot.clone())
    }

    pub(super) fn reveal_matching(
        &self,
        job_id: &str,
        required_epoch: Option<u64>,
    ) -> Option<RevealTarget> {
        self.history
            .iter()
            .find(|item| {
                item.snapshot.job_id == job_id && epoch_matches(item.local_epoch, required_epoch)
            })
            .and_then(|item| item.reveal.clone())
            .filter(|target| required_epoch.is_none_or(|ep| target.local_epoch == ep))
    }
}
