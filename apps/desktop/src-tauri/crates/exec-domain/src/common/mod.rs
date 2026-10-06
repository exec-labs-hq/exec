//! Shared portable process and environment primitives.
//!
//! These helpers are used by several domain areas. Keeping them here prevents
//! domain modules from reaching back into the desktop shell for process,
//! environment, or bounded-writer behavior.

pub mod bounded_command;
pub mod command_pipe;
pub mod login_env;
pub mod ndjson;
pub mod toolchain;
