//! Why a pursuit paused, and what the person is told.
//!
//! One table is the taxonomy of `loop-failures.md`: every code has a short
//! cause, the shape of its issue line, what happens next, and whether the
//! failure is retried before the agent starts. The text is built here, from
//! typed facts, so the inbox, the Run page, and the native notice never invent
//! their own wording.

use super::sanitize::sanitize_error;

/// Characters of a notice body and of the stored pause detail.
pub const NOTICE_BODY_CHARS: usize = 400;
pub const PAUSE_DETAIL_CHARS: usize = 2048;
const SUMMARY_CHARS: usize = 400;

/// Every way a pursuit can pause. `schedule_missed` and `engine_unhealthy` pause
/// nothing, so they are not here.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum PauseCode {
    NetworkUnavailable,
    GitAuthFailed,
    BaseBranchMissing,
    RepositoryUnavailable,
    WorkspaceUnavailable,
    WorkspaceNeedsReview,
    AgentUnavailable,
    SkillUnavailable,
    AgentSpawnFailed,
    PromptUncertain,
    InternalError,
    ProviderUnreachable,
    ProviderRateLimited,
    ProviderAuth,
    ProviderUnavailable,
    ModelUnavailable,
    ContextExceeded,
    AgentCrashed,
    SessionClosed,
    AgentStalled,
    AgentWaitingForPerson,
    AgentError,
    WorkspaceRemoved,
    Blocked,
    NoReport,
    PlanNotDone,
    CloseFailed,
    TimeLimit,
    RunLimit,
    ExecRestarted,
}

/// What Exec observed, already typed. Free text is sanitized on the way in.
#[derive(Debug, Clone, Default)]
pub struct PauseFacts {
    /// The agent's display name, for example `Codex`.
    pub agent: Option<String>,
    /// The observed error or the agent's own question.
    pub error: Option<String>,
    /// A host, a branch, a model, a limit, or how Exec stopped.
    pub subject: Option<String>,
    /// A count, for example open plan items.
    pub count: Option<i64>,
}

/// The saved words for one pause. Stored with the Run and in the inbox row.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PauseCopy {
    /// A few words: `Git host unreachable`.
    pub cause: &'static str,
    /// Where the pursuit was: before the agent started, while it worked, or Exec itself.
    pub happened: &'static str,
    pub issue: String,
    pub next: &'static str,
    /// The person must type an answer before `Resume Run`.
    pub awaiting_input: bool,
}

struct Entry {
    code: PauseCode,
    name: &'static str,
    cause: &'static str,
    happened: &'static str,
    issue: &'static str,
    next: &'static str,
    retried: bool,
    awaiting: bool,
}

const STARTING: &str = "While Exec was preparing the Run";
const WORKING: &str = "While the agent was working";
const EXEC: &str = "While Exec was running";
const RESUME: &str = "Choose Resume Run to continue.";
const FIX_THEN_RESUME: &str = "Fix this, then choose Resume Run.";

const fn entry(
    code: PauseCode,
    name: &'static str,
    cause: &'static str,
    happened: &'static str,
    issue: &'static str,
    next: &'static str,
) -> Entry {
    Entry {
        code,
        name,
        cause,
        happened,
        issue,
        next,
        retried: false,
        awaiting: false,
    }
}

const fn retried(entry: Entry) -> Entry {
    Entry {
        retried: true,
        ..entry
    }
}

const fn awaiting(entry: Entry) -> Entry {
    Entry {
        awaiting: true,
        ..entry
    }
}

use PauseCode as C;

const TABLE: &[Entry] = &[
    retried(entry(C::NetworkUnavailable, "network_unavailable", "Git host unreachable", STARTING,
        "A network step failed while preparing the workspace: {error}. Exec tried 3 times.",
        "Check the connection to the Git host, then choose Resume Run.")),
    entry(C::GitAuthFailed, "git_auth_failed", "Git refused access", STARTING,
        "Git refused access to {subject}: {error}.", FIX_THEN_RESUME),
    entry(C::BaseBranchMissing, "base_branch_missing", "default branch missing", STARTING,
        "The default branch {subject} was not found.", FIX_THEN_RESUME),
    entry(C::RepositoryUnavailable, "repository_unavailable", "repository unavailable", STARTING,
        "The repository folder is missing or is not a Git repository.", FIX_THEN_RESUME),
    retried(entry(C::WorkspaceUnavailable, "workspace_unavailable", "work tree not created", STARTING,
        "Exec could not create the work tree: {error}.", FIX_THEN_RESUME)),
    entry(C::WorkspaceNeedsReview, "workspace_needs_review", "work tree needs review", STARTING,
        "A half-made work tree was found and kept untouched.",
        "Look at the work tree, then choose Run now to start fresh."),
    entry(C::AgentUnavailable, "agent_unavailable", "agent unavailable", STARTING,
        "{agent} is not installed or is turned off.", "Install or turn on the agent, then choose Resume Run."),
    entry(C::SkillUnavailable, "skill_unavailable", "Loops guide missing", STARTING,
        "Exec's Loops guide is not installed.", "Reinstall Exec's skills in Settings, then choose Resume Run."),
    entry(C::AgentSpawnFailed, "agent_spawn_failed", "agent did not start", STARTING,
        "{agent} could not be started: {error}.", FIX_THEN_RESUME),
    entry(C::PromptUncertain, "prompt_uncertain", "first instruction unconfirmed", STARTING,
        "Exec could not tell whether the agent received its first instruction.",
        "Open the work tree to see what the agent did, then choose Resume Run."),
    entry(C::InternalError, "internal_error", "internal problem", STARTING,
        "Exec hit an internal problem starting this Run ({error}). Nothing was lost.", RESUME),
    entry(C::ProviderUnreachable, "provider_unreachable", "provider unreachable", WORKING,
        "{agent} lost its connection to its provider: {error}.", RESUME),
    entry(C::ProviderRateLimited, "provider_rate_limited", "provider rate limit", WORKING,
        "{agent}'s provider limited requests: {error}.", "Wait a little, then choose Resume Run."),
    entry(C::ProviderAuth, "provider_auth", "agent not signed in", WORKING,
        "{agent} is not signed in or its key was refused: {error}.",
        "Sign the agent in again, then choose Resume Run."),
    entry(C::ProviderUnavailable, "provider_unavailable", "provider unavailable", WORKING,
        "{agent}'s provider is unavailable: {error}.", RESUME),
    entry(C::ModelUnavailable, "model_unavailable", "model unavailable", WORKING,
        "The model {subject} is not available: {error}.", "Choose another model for this Loop, then Resume Run."),
    entry(C::ContextExceeded, "context_exceeded", "conversation too long", WORKING,
        "The conversation grew past the model's limit.", "Choose Resume Run to continue in a fresh conversation."),
    entry(C::AgentCrashed, "agent_crashed", "agent stopped", WORKING,
        "{agent} stopped unexpectedly ({error}).", RESUME),
    entry(C::SessionClosed, "session_closed", "conversation closed", WORKING,
        "The agent's conversation was closed before it reported.", RESUME),
    entry(C::AgentStalled, "agent_stalled", "agent went quiet", WORKING,
        "The agent showed no activity for 30 minutes.", RESUME),
    awaiting(entry(C::AgentWaitingForPerson, "agent_waiting_for_person", "the agent needs you", WORKING,
        "{agent} is waiting for you: {error}.", "Type your answer and choose Resume Run.")),
    entry(C::AgentError, "agent_error", "agent failed", WORKING,
        "{agent} failed: {error}.", RESUME),
    entry(C::WorkspaceRemoved, "workspace_removed", "work tree removed", WORKING,
        "The work tree for this Run was removed.", "Choose Run now to start fresh."),
    awaiting(entry(C::Blocked, "blocked", "the agent needs you", WORKING,
        "The agent asked: {error}", "Type your answer and choose Resume Run.")),
    entry(C::NoReport, "no_report", "no report", WORKING,
        "Two Runs ended without a report.", RESUME),
    entry(C::PlanNotDone, "plan_not_done", "plan not finished", WORKING,
        "The agent says it is done, but {count} plan items are still open.", RESUME),
    entry(C::CloseFailed, "close_failed", "agent would not stop", WORKING,
        "Exec could not stop the agent.", "Stop it from the workspace, then choose Resume Run."),
    entry(C::TimeLimit, "time_limit", "time limit reached", WORKING,
        "This pursuit used its whole {subject} limit.", "Choose Resume Run to continue with a fresh time limit."),
    entry(C::RunLimit, "run_limit", "Run limit reached", WORKING,
        "This Loop used its 100 Runs without finishing.", "Choose Resume Run to continue with a fresh count."),
    entry(C::ExecRestarted, "exec_restarted", "Exec was interrupted", EXEC,
        "Exec was {subject} while the agent was working. Everything done so far is in the work tree.", RESUME),
];

impl PauseCode {
    fn entry(self) -> &'static Entry {
        TABLE
            .iter()
            .find(|entry| entry.code == self)
            .expect("every code is in the table")
    }

    pub fn all() -> impl Iterator<Item = Self> {
        TABLE.iter().map(|entry| entry.code)
    }

    pub fn as_str(self) -> &'static str {
        self.entry().name
    }

    pub fn parse(value: &str) -> Option<Self> {
        TABLE
            .iter()
            .find(|entry| entry.name == value)
            .map(|entry| entry.code)
    }

    /// Whether the start is retried automatically, three times, before pausing.
    pub fn retried_before_start(self) -> bool {
        self.entry().retried
    }

    /// The notification kind of the pause.
    pub fn notification_kind(self) -> &'static str {
        match self {
            Self::TimeLimit => "loops.run.time_limit",
            _ if self.entry().awaiting => "loops.run.blocked",
            _ => "loops.run.failed",
        }
    }

    /// The Run ends `time_limit_exceeded` only for the time limit.
    pub fn is_time_limit(self) -> bool {
        self == Self::TimeLimit
    }

    pub fn copy(self, facts: &PauseFacts, home: Option<&str>) -> PauseCopy {
        let entry = self.entry();
        let clean = |text: &Option<String>, fallback: &str| match text {
            Some(text) => sanitize_error(text, home, PAUSE_DETAIL_CHARS),
            None => fallback.to_string(),
        };
        let issue = entry
            .issue
            .replace("{agent}", &clean(&facts.agent, "The agent"))
            .replace("{error}", &clean(&facts.error, "no details were reported"))
            .replace("{subject}", &clean(&facts.subject, "unknown"))
            .replace("{count}", &facts.count.unwrap_or(0).to_string());
        PauseCopy {
            cause: entry.cause,
            happened: entry.happened,
            issue: sanitize_error(&issue, home, SUMMARY_CHARS),
            next: entry.next,
            awaiting_input: entry.awaiting,
        }
    }
}

#[cfg(test)]
#[path = "failure_tests.rs"]
mod tests;
