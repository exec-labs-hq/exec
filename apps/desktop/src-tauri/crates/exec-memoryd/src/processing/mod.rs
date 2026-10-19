//! How far each chat has come in memory processing, derived in one place.

pub mod derive;
pub mod result;
pub mod store;

pub use store::{chats_for_ids, for_ids, needing_work, recently_done, Work};
