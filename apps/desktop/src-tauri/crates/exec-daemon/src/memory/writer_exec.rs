//! Bounded, private execution of a curation lesson writer.
//!
//! A route names one coding agent. A managed agent answers through a private
//! harness-host session; a terminal agent answers through its own one-shot
//! command. Both return text, so parsing, the single repair attempt and the
//! failure reasons are shared and cannot drift between the two paths.

mod managed;
mod terminal;

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use exec_domain::harness_host::runtime::HarnessHostRuntime;
use exec_memory_protocol::{
    DraftedLesson, WriterCandidate, WriterError, WriterRequest, WriterUnavailable,
    TERMINAL_ID_PREFIX,
};
use serde_json::Value;
use uuid::Uuid;

use crate::capabilities::SessionAuthority;

use super::writer_output::parse_output;
use super::writer_prompt::build_prompt;
use super::writer_route::run_with_fallback;

pub use terminal::TerminalWriter;

/// How long one writer attempt may take, whichever kind of agent runs it.
const WRITER_DEADLINE: Duration = Duration::from_secs(120);

/// How much of a parse error the one repair attempt is told about.
const REPAIR_DETAIL_CHARS: usize = 240;

/// First answer, or the single retry after an unparseable one. The retry is a
/// fresh session, never a continuation, so the agent has no history to repeat.
#[derive(Clone, Copy)]
enum Attempt {
    First,
    Repair,
}

impl Attempt {
    const fn owner_prefix(self) -> &'static str {
        match self {
            Self::First => "memory-lesson",
            Self::Repair => "memory-lesson-repair",
        }
    }
}

pub struct WriterExecutor {
    runtime: Arc<HarnessHostRuntime>,
    session: Arc<SessionAuthority>,
    runs_root: PathBuf,
    /// Present once terminal agents can be launched. Without it a terminal
    /// route reports `Unsupported`, so tests and embedders opt in explicitly.
    terminal: Option<TerminalWriter>,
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
            terminal: None,
        }
    }

    #[must_use]
    pub fn with_terminal_agents(mut self, terminal: TerminalWriter) -> Self {
        self.terminal = Some(terminal);
        self
    }

    /// Removes run directories a crash left behind. Every run deletes its own
    /// directory, so anything present at startup belongs to a dead process.
    pub async fn remove_abandoned_runs(&self) {
        let root = self.runs_root.clone();
        let _ = tokio::task::spawn_blocking(move || std::fs::remove_dir_all(root)).await;
    }

    pub async fn run(&self, request: WriterRequest) -> Result<DraftedLesson, WriterError> {
        if request.route.is_empty() {
            return Err(WriterError::NoRoute);
        }
        let user_id = self
            .current_user_id()
            .ok_or(WriterError::Unavailable(WriterUnavailable::AccountChanged))?;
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
            Err(WriterError::Unavailable(WriterUnavailable::AccountChanged))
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
        let first = self
            .answer(
                user_id,
                run_directory,
                request,
                &candidate,
                prompt,
                Attempt::First,
            )
            .await;
        let candidate = &candidate;
        settle_with_one_repair(
            first,
            story,
            &candidate.harness_id,
            |repair_prompt| async move {
                self.answer(
                    user_id,
                    run_directory,
                    request,
                    candidate,
                    &repair_prompt,
                    Attempt::Repair,
                )
                .await
            },
        )
        .await
    }

    /// One round trip with the chosen agent, returning its raw text.
    ///
    /// The account is checked on both sides: a run that began for one person
    /// must never hand its answer to another.
    async fn answer(
        &self,
        user_id: &str,
        run_directory: &Path,
        request: &WriterRequest,
        candidate: &WriterCandidate,
        prompt: &str,
        attempt: Attempt,
    ) -> Result<String, WriterError> {
        let changed = || WriterError::Unavailable(WriterUnavailable::AccountChanged);
        if !self.is_current_account(user_id) {
            return Err(changed());
        }
        let text = if candidate.harness_id.starts_with(TERMINAL_ID_PREFIX) {
            let terminal = self
                .terminal
                .as_ref()
                .ok_or(WriterError::Unavailable(WriterUnavailable::Unsupported))?;
            terminal
                .answer(
                    user_id,
                    run_directory,
                    &candidate.harness_id,
                    prompt,
                    || self.is_current_account(user_id),
                )
                .await
                .map_err(WriterError::Unavailable)
        } else {
            self.managed_answer(user_id, run_directory, request, candidate, prompt, attempt)
                .await
        };
        if !self.is_current_account(user_id) {
            return Err(changed());
        }
        text
    }
}

/// Turns a first answer into a lesson, asking once more when it was unusable.
///
/// Unusable means text that does not parse, or no text at all. Anything else
/// (an unavailable agent, a changed account) ends the attempt, because asking
/// again would not help and must not reach another agent.
async fn settle_with_one_repair<Again, Fut>(
    first: Result<String, WriterError>,
    story: &Value,
    harness_id: &str,
    ask_again: Again,
) -> Result<DraftedLesson, WriterError>
where
    Again: FnOnce(String) -> Fut,
    Fut: std::future::Future<Output = Result<String, WriterError>>,
{
    let detail = match first {
        Ok(text) => match parse_output(text.as_bytes(), story, harness_id) {
            Err(WriterError::BadOutput(detail)) => detail,
            settled => return settled,
        },
        Err(WriterError::BadOutput(detail)) => detail,
        Err(other) => return Err(other),
    };
    let detail: String = detail.chars().take(REPAIR_DETAIL_CHARS).collect();
    let repair_prompt = build_prompt(story, Some(&detail))?;
    let second = ask_again(repair_prompt).await?;
    parse_output(second.as_bytes(), story, harness_id)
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
    let failed = || WriterError::Unavailable(WriterUnavailable::Failed);
    tokio::task::spawn_blocking(move || {
        std::fs::create_dir_all(&directory).map_err(|_| failed())?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&directory, std::fs::Permissions::from_mode(0o700))
                .map_err(|_| failed())?;
        }
        Ok(())
    })
    .await
    .map_err(|_| failed())?
}

#[cfg(test)]
mod terminal_tests;
#[cfg(test)]
#[path = "writer_exec_tests.rs"]
mod tests;
