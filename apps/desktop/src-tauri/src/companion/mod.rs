//! The call pill, outside the Console window.
//!
//! While a call is live and the Console is not in front, the pill floats above other apps so the
//! person can always see that the microphone is open and can mute or end the call.
//!
//! ```text
//!   Console (owns the call) -- companion_sync --> shell --> companion window (draws the pill)
//!   Console <-- companion://action -- shell <-- companion_action -- companion window
//!   Console <-- companion://choose -- shell <-- companion_choose -- companion window (place, agent, model, effort)
//! ```
//!
//! The Console stays the only owner of call state. The shell keeps the last state it was given so a
//! window created a moment late still draws the right thing, and decides nothing else.

mod choices;
pub mod commands;
mod dismiss;
mod frame;
mod menu;
mod models;
pub(crate) mod panel;
mod placement;
mod saved;
mod state;
mod window;

pub use state::CompanionStore;

/// Window label. Capabilities and the caller checks key on it.
pub(crate) const COMPANION_LABEL: &str = "companion";
/// Sent to the companion window whenever the state changes (`null` when hidden).
pub(crate) const STATE_EVENT: &str = "companion://state";
/// Sent to the Console when a control on the pill is used.
pub(crate) const ACTION_EVENT: &str = "companion://action";
/// Sent to the Console when a place, agent, model or effort is picked on the pill: `{kind, id}`.
pub(crate) const CHOOSE_EVENT: &str = "companion://choose";
/// Sent to the pill when the person clicked outside it while a menu was open.
pub(crate) const DISMISS_EVENT: &str = "companion://dismiss";
