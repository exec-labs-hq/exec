//! Durable and path-safe Loop report operations.

mod content;
mod paths;
mod reader;
mod safe_fs;

#[cfg(test)]
mod tests;

pub use content::{render, write, ReportSubject};
#[allow(unused_imports)]
pub use paths::{absolute_path, relative_path};
pub use reader::{read, read_committed};

pub const MAX_REPORT_BYTES: usize = 64 * 1024;
pub const EXEC_REPORT_PREFIX: &str = ".exec/loops/";
