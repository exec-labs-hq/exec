//! Parsing for Command Code session JSONL.
//!
//! Command Code writes Pi's session format, so Pi's parser reads it.

use std::path::Path;

use super::identity::{DISPLAY_NAME, HARNESS_ID};
use crate::adapters::pi::parse::{parse_pi_format, PiFlavor};
use crate::contracts::{NormalizedTrajectory, SourceError};

const FLAVOR: PiFlavor = PiFlavor {
    harness_id: HARNESS_ID,
    display_name: DISPLAY_NAME,
};

pub fn parse_command_code_file(
    path: &Path,
    session_id: &str,
    start_offset: u64,
) -> Result<(NormalizedTrajectory, u64), SourceError> {
    parse_pi_format(path, session_id, start_offset, FLAVOR)
}
