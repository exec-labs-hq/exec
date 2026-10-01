//! Coverage vocabulary for agent history sources.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SourceCoverage {
    /// Full event fidelity including visible messages, tool calls, and outcomes.
    Complete,
    /// Known partial coverage (e.g. older session format, missed steps, or truncated output).
    Partial,
    /// Session metadata only (e.g. title, timestamps, outcomes without event bodies).
    MetadataOnly,
    /// Source is unavailable or cannot be read safely.
    Unavailable,
}

impl SourceCoverage {
    pub fn is_usable(&self) -> bool {
        matches!(self, Self::Complete | Self::Partial | Self::MetadataOnly)
    }

    pub fn display_label(&self) -> &'static str {
        match self {
            Self::Complete => "Complete",
            Self::Partial => "Partial",
            Self::MetadataOnly => "Metadata only",
            Self::Unavailable => "Unavailable",
        }
    }
}
