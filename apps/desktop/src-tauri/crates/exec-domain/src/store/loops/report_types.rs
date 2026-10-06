//! The words `loop_report` speaks: its request, its answers, and what the engine reads back.

use super::super::child_gate::Outstanding;
use crate::loops::verdict::Verdict;

pub struct ReportRequest<'a> {
    pub user_id: &'a str,
    pub run_id: &'a str,
    pub status: Verdict,
    pub summary: &'a str,
    pub report: Option<&'a str>,
    pub now_ms: i64,
    pub home: Option<&'a str>,
}

/// What the agent is told to do next.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NextStep {
    /// This Run is finished. End the turn.
    Stop,
    KeepWorking,
    WaitForPerson,
}

/// What the engine needs after the commit.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReportedRun {
    pub run_id: String,
    pub loop_id: String,
    pub pursuit_id: String,
    pub thread_id: Option<String>,
    pub conversation_id: Option<String>,
    /// The Run admitted to continue the pursuit, if there is one.
    pub continues_as: Option<String>,
    /// The goal was achieved and the Loop asks for its work tree to be removed.
    pub archive_workspace: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Accepted {
    pub status: Verdict,
    pub next: NextStep,
    pub replay: bool,
    pub run: ReportedRun,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ReportOutcome {
    Accepted(Accepted),
    /// `achieved` while the plan has open items. Nothing changed.
    PlanOpen {
        done: usize,
        total: usize,
    },
    /// Child work is still queued, admitting, or running. Nothing changed.
    Outstanding(Outstanding),
    /// The required plan cannot be found or parsed; achievement is unproven.
    PlanUnavailable,
    AlreadyReported(Verdict),
    /// Not a live Loop Run of this person.
    NotLive,
    Invalid(&'static str),
}
