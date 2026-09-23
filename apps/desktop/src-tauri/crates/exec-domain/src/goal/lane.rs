use serde::{Deserialize, Serialize};

/// The board column derived from a Goal's latest Run.
///
/// This is intentionally a value, not a persisted state. No mutation API is
/// provided because the lane must always reflect the latest Run.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GoalLane {
    #[serde(rename = "scheduled", alias = "planning")]
    Scheduled,
    NeedsYou,
    Running,
    Done,
}

/// The durable lifecycle phase of a Run.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RunPhase {
    Planning,
    Preparing,
    Running,
    NeedsHuman,
    Review,
    Settled,
}

/// The durable terminal outcome of a settled Run.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RunOutcome {
    Succeeded,
    Failed,
    Stopped,
    TimeLimitExceeded,
}

/// The fields needed to derive a board lane from the latest Run.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RunState {
    pub phase: RunPhase,
    pub outcome: Option<RunOutcome>,
}

/// Derive the board lane from the latest Run, without creating any write path.
pub fn lane(latest: Option<&RunState>) -> GoalLane {
    let Some(latest) = latest else {
        return GoalLane::Scheduled;
    };

    match latest.phase {
        RunPhase::Planning | RunPhase::Preparing => GoalLane::Scheduled,
        RunPhase::NeedsHuman => GoalLane::NeedsYou,
        RunPhase::Running => GoalLane::Running,
        RunPhase::Review => GoalLane::NeedsYou,
        RunPhase::Settled if latest.outcome == Some(RunOutcome::Succeeded) => GoalLane::Done,
        RunPhase::Settled => GoalLane::NeedsYou,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const OUTCOMES: [Option<RunOutcome>; 5] = [
        None,
        Some(RunOutcome::Succeeded),
        Some(RunOutcome::Failed),
        Some(RunOutcome::Stopped),
        Some(RunOutcome::TimeLimitExceeded),
    ];

    #[test]
    fn no_run_is_scheduled() {
        assert_eq!(lane(None), GoalLane::Scheduled);
    }

    #[test]
    fn every_phase_and_outcome_pair_has_a_deterministic_lane() {
        for phase in [
            RunPhase::Planning,
            RunPhase::Preparing,
            RunPhase::Running,
            RunPhase::NeedsHuman,
            RunPhase::Review,
            RunPhase::Settled,
        ] {
            for outcome in OUTCOMES {
                let current = RunState { phase, outcome };
                let expected = match phase {
                    RunPhase::Planning | RunPhase::Preparing => GoalLane::Scheduled,
                    RunPhase::NeedsHuman => GoalLane::NeedsYou,
                    RunPhase::Running => GoalLane::Running,
                    RunPhase::Review => GoalLane::NeedsYou,
                    RunPhase::Settled if outcome == Some(RunOutcome::Succeeded) => GoalLane::Done,
                    RunPhase::Settled => GoalLane::NeedsYou,
                };
                assert_eq!(lane(Some(&current)), expected);
            }
        }
    }

    #[test]
    fn settled_failure_lands_in_needs_you_not_done() {
        let failed = RunState {
            phase: RunPhase::Settled,
            outcome: Some(RunOutcome::Failed),
        };

        assert_eq!(lane(Some(&failed)), GoalLane::NeedsYou);
    }
}
