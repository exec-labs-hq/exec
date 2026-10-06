//! The inbox, as storage.
//!
//! Producers write conditions and events; a person's read and dismissal state
//! is written only by the commands they trigger. Those ownership columns never
//! cross, so a background pass cannot mark something read on their behalf.

mod delivery;
mod display;
mod query;
mod reconciliation;
mod records;
mod target;
mod types;

pub use display::DisplaySnapshot;
pub(in crate::store) use reconciliation::upsert_within;
pub use target::NotificationTarget;
pub use types::{
    InboxCursor, InboxFilter, NotificationRecord, NotificationSummary, NotificationWrite,
};

#[cfg(test)]
mod tests;

#[cfg(test)]
mod display_tests;
