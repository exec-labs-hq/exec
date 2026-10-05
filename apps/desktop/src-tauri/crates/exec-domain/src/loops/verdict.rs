//! What an agent reports, and the bounds that keep a pursuit finite.

/// The three things a Loop agent can say when it stops.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Verdict {
    /// The goal is met and verified.
    Achieved,
    /// Not yet. The next Run picks up where this one stopped.
    Continue,
    /// A person is needed.
    Blocked,
}

impl Verdict {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Achieved => "achieved",
            Self::Continue => "continue",
            Self::Blocked => "blocked",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "achieved" => Some(Self::Achieved),
            "continue" => Some(Self::Continue),
            "blocked" => Some(Self::Blocked),
            _ => None,
        }
    }
}

/// A pursuit never has more Runs than this.
pub const MAX_RUNS_PER_PURSUIT: i64 = 100;
/// Two Runs in a row that end without a report pause the pursuit.
pub const STALL_LIMIT: u8 = 2;
/// Reminders sent to an agent that ended its turn without reporting.
pub const MAX_REMINDERS: i64 = 2;
pub const MAX_SUMMARY_BYTES: usize = 4_096;
pub const MAX_REPORT_BYTES: usize = 65_536;
