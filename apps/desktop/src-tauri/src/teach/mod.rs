//! Teaching: an agent explains something by voice while drawing it.
//!
//! ```text
//!   person asks by voice -> Console delivers it, calls teach_begin (grant for that conversation)
//!   agent -> explain_step / explain_end (MCP) -> grants validate -> teach://step -> Console player
//!   Console player -> narrate (voice) ... audible -> teach_present -> overlay or Stage draws
//! ```
//!
//! Everything an agent sends is checked in `grants` before anything is drawn or spoken, and a
//! renderer only ever receives a step that passed that check.

pub mod commands;
mod grants;
mod handoff;
mod navigation_state;
mod ownership;
mod presentation;
mod schemas;
pub mod state;
pub mod tools;
mod view_policy;
mod windows;

pub use state::TeachState;

pub(crate) use ownership::install_lifecycle;
