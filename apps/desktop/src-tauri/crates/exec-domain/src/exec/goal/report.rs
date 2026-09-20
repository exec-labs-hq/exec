//! Durable, bounded, and path-safe Goal Run report operations.

mod content;
mod paths;
mod reader;
pub(in crate::exec::goal) mod safe_fs;

#[cfg(test)]
mod tests;

#[allow(unused_imports)]
pub use content::{
    render, render_terminal, write, ReportRecord, ReportSubject, TerminalReportSubject,
};
#[allow(unused_imports)]
pub use paths::{absolute_path, relative_path};
#[allow(unused_imports)]
pub use reader::{read, read_committed};
pub(crate) use reader::{read_state, ReportRead};

pub const MAX_REPORT_BYTES: usize = 64 * 1024;
pub const EXEC_REPORT_PREFIX: &str = ".exec/goals/";
