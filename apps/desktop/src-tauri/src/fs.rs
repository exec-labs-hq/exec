//! Desktop adapters for portable repository filesystem operations.

use crate::reliability::ServiceError;

pub(crate) mod commands;
mod runtime;

pub use exec_domain::fs::*;
pub(crate) use runtime::{current_user, run_finite_fs};

pub(crate) fn fs_error(message: impl Into<String>) -> ServiceError {
    ServiceError::new("io_failed", message, true)
}
