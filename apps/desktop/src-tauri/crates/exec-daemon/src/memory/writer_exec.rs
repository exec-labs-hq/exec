//! Bounded, private harness execution for a curation lesson writer.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use exec_domain::harness_host::runtime::{
    close_scoped_session, interrupt_scoped_session, open_scoped_session,
    read_scoped_session_output, send_scoped_session_text_with_effort, HarnessHostRuntime,
    ReviewSessionSignal, ScopedSessionKind,
};
use exec_domain::reliability::ServiceError;
use exec_memory_protocol::{DraftedLesson, WriterCandidate, WriterError, WriterRequest};
use serde_json::Value;
use tokio::sync::mpsc::UnboundedReceiver;
use uuid::Uuid;

use crate::capabilities::SessionAuthority;

use super::writer_output::parse_output;
use super::writer_prompt::build_prompt;
use super::writer_route::run_with_fallback;

const WRITER_DEADLINE: Duration = Duration::from_secs(120);

pub struct WriterExecutor {
    runtime: Arc<HarnessHostRuntime>,
    session: Arc<SessionAuthority>,
    runs_root: PathBuf,
}

impl WriterExecutor {
    pub fn new(
        runtime: Arc<HarnessHostRuntime>,
        session: Arc<SessionAuthority>,
        private_root: &Path,
    ) -> Self {
        Self {
            runtime,
            session,
            runs_root: private_root.join("memory").join("writer-runs"),
        }
    }

    pub async fn run(&self, request: WriterRequest) -> Result<DraftedLesson, WriterError> {
        if request.route.is_empty() {
            return Err(WriterError::NoRoute);
        }
        let user_id = self.current_user_id().ok_or(WriterError::Unavailable)?;
        let run_directory = self.runs_root.join(Uuid::new_v4().to_string());
        let story = story_with_similar(&request)?;
        let prompt = build_prompt(&story, None)?;
        prepare_run(&run_directory).await?;
        let result = self
            .run_route(&user_id, &run_directory, &request, &story, &prompt)
            .await;
        let _ = tokio::task::spawn_blocking({
            let directory = run_directory.clone();
            move || std::fs::remove_dir_all(directory)
        })
        .await;
        if self.is_current_account(&user_id) {
            result
        } else {
            Err(WriterError::Unavailable)
        }
    }

    fn current_user_id(&self) -> Option<String> {
        self.session.principal().map(|principal| principal.user_id)
    }

    fn is_current_account(&self, user_id: &str) -> bool {
        self.current_user_id().as_deref() == Some(user_id)
    }

    async fn run_route(
        &self,
        user_id: &str,
        run_directory: &Path,
        request: &WriterRequest,
        story: &Value,
        prompt: &str,
    ) -> Result<DraftedLesson, WriterError> {
        run_with_fallback(&request.route, |candidate| {
            self.run_candidate(user_id, run_directory, request, story, prompt, candidate)
        })
        .await
    }

    async fn run_candidate(
        &self,
        user_id: &str,
        run_directory: &Path,
        request: &WriterRequest,
        story: &Value,
        prompt: &str,
        candidate: WriterCandidate,
    ) -> Result<DraftedLesson, WriterError> {
        if !self.is_current_account(user_id) {
            return Err(WriterError::Unavailable);
        }
        let owner_id = format!("memory-lesson:{}", request.job_id);
        let mut watcher = None;
        let session = open_scoped_session(
            self.runtime.clone(),
            user_id.to_owned(),
            owner_id.clone(),
            format!("memory-lesson:{}", Uuid::new_v4()),
            run_directory.to_string_lossy().into_owned(),
            candidate.harness_id.clone(),
            candidate.model_id.clone(),
            ScopedSessionKind::MemoryLesson,
            Some(&mut watcher),
        )
        .await
        .map_err(|_| WriterError::Unavailable)?;
        let session_id = session.binding.session_id;
        if !self.is_current_account(user_id) {
            let _ = close_scoped_session(self.runtime.clone(), user_id, &session_id).await;
            return Err(WriterError::Unavailable);
        }
        let sent = send_scoped_session_text_with_effort(
            self.runtime.clone(),
            user_id.to_owned(),
            &owner_id,
            &session_id,
            prompt.to_owned(),
            candidate.model_effort.clone(),
        )
        .await;
        let completed = sent.is_ok() && wait_for_writer_turn(watcher).await;
        let account_active = self.is_current_account(user_id);
        if !completed || !account_active {
            interrupt_scoped_session(self.runtime.clone(), user_id, &session_id).await;
        }
        let output = if completed && account_active {
            read_scoped_session_output(self.runtime.clone(), user_id, &owner_id, &session_id)
                .await
                .map_err(writer_output_failure)
        } else {
            Err(WriterError::Unavailable)
        };
        if close_scoped_session(self.runtime.clone(), user_id, &session_id)
            .await
            .is_err()
        {
            return Err(WriterError::Unavailable);
        }
        if !completed || !self.is_current_account(user_id) {
            return Err(WriterError::Unavailable);
        }
        let parsed =
            output.and_then(|text| parse_output(text.as_bytes(), story, &candidate.harness_id));
        match parsed {
            Ok(lesson) => Ok(lesson),
            Err(error @ WriterError::BadOutput(_)) => {
                self.repair_once(user_id, run_directory, request, story, &candidate, &error)
                    .await
            }
            Err(error) => Err(error),
        }
    }

    async fn repair_once(
        &self,
        user_id: &str,
        run_directory: &Path,
        request: &WriterRequest,
        story: &Value,
        candidate: &WriterCandidate,
        error: &WriterError,
    ) -> Result<DraftedLesson, WriterError> {
        if !self.is_current_account(user_id) {
            return Err(WriterError::Unavailable);
        }
        let detail = match error {
            WriterError::BadOutput(message) => message.chars().take(240).collect::<String>(),
            _ => return Err(WriterError::BadOutput("lesson output was invalid".into())),
        };
        let prompt = build_prompt(story, Some(&detail))?;
        let owner_id = format!("memory-lesson-repair:{}", request.job_id);
        let mut watcher = None;
        let session = open_scoped_session(
            self.runtime.clone(),
            user_id.to_owned(),
            owner_id.clone(),
            format!("memory-lesson-repair:{}", Uuid::new_v4()),
            run_directory.to_string_lossy().into_owned(),
            candidate.harness_id.clone(),
            candidate.model_id.clone(),
            ScopedSessionKind::MemoryLesson,
            Some(&mut watcher),
        )
        .await
        .map_err(|_| WriterError::Unavailable)?;
        let session_id = session.binding.session_id;
        if !self.is_current_account(user_id) {
            let _ = close_scoped_session(self.runtime.clone(), user_id, &session_id).await;
            return Err(WriterError::Unavailable);
        }
        let sent = send_scoped_session_text_with_effort(
            self.runtime.clone(),
            user_id.to_owned(),
            &owner_id,
            &session_id,
            prompt,
            candidate.model_effort.clone(),
        )
        .await;
        let completed = sent.is_ok() && wait_for_writer_turn(watcher).await;
        let account_active = self.is_current_account(user_id);
        if !completed || !account_active {
            interrupt_scoped_session(self.runtime.clone(), user_id, &session_id).await;
        }
        let output = if completed && account_active {
            read_scoped_session_output(self.runtime.clone(), user_id, &owner_id, &session_id)
                .await
                .map_err(writer_output_failure)
        } else {
            Err(WriterError::Unavailable)
        };
        if close_scoped_session(self.runtime.clone(), user_id, &session_id)
            .await
            .is_err()
        {
            return Err(WriterError::Unavailable);
        }
        if !self.is_current_account(user_id) {
            return Err(WriterError::Unavailable);
        }
        parse_output(output?.as_bytes(), story, &candidate.harness_id)
    }
}

fn writer_output_failure(error: ServiceError) -> WriterError {
    if error.retryable {
        WriterError::Unavailable
    } else {
        WriterError::BadOutput("writer answer was unavailable".into())
    }
}

fn story_with_similar(request: &WriterRequest) -> Result<Value, WriterError> {
    let mut story = request.story.clone();
    let Some(object) = story.as_object_mut() else {
        return Err(WriterError::BadOutput("story must be a JSON object".into()));
    };
    let similar = serde_json::to_value(&request.similar)
        .map_err(|_| WriterError::BadOutput("similar-memory encoding failed".into()))?;
    object.insert("similar_memories".into(), similar);
    Ok(story)
}

async fn prepare_run(run_directory: &Path) -> Result<(), WriterError> {
    let directory = run_directory.to_owned();
    tokio::task::spawn_blocking(move || {
        std::fs::create_dir_all(&directory).map_err(|_| WriterError::Unavailable)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&directory, std::fs::Permissions::from_mode(0o700))
                .map_err(|_| WriterError::Unavailable)?;
        }
        Ok(())
    })
    .await
    .map_err(|_| WriterError::Unavailable)?
}

async fn wait_for_writer_turn(mut watcher: Option<UnboundedReceiver<ReviewSessionSignal>>) -> bool {
    let Some(watcher) = watcher.as_mut() else {
        return false;
    };
    matches!(
        tokio::time::timeout(WRITER_DEADLINE, watcher.recv()).await,
        Ok(Some(ReviewSessionSignal::TurnCompleted))
    )
}

#[cfg(test)]
#[path = "writer_exec_tests.rs"]
mod tests;
