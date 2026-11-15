//! Looking at the screen while Exec explains something: who may, and the one tool that does it.
//!
//! ```text
//!   person asks by voice -> Console calls teach_begin (permission for that conversation)
//!   agent -> screen_read (MCP) -> grants check the permission -> one look at the display
//!   request over -> Console calls teach_end
//! ```
//!
//! The picture is only ever taken for the conversation that was just asked something by voice, and
//! only while the account that asked is still the one signed in.

pub mod commands;
mod grants;
mod ownership;
pub mod state;
pub mod tools;

pub use state::TeachState;
