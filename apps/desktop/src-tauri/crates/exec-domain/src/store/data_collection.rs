//! Repository-scoped, opt-in collection policy and durable local outbox.
//!
//! A missing policy means local-only.
//! The ledger queues an eligible item in its append transaction, so the item,
//! policy snapshot, and outbox row are committed together or not at all.
#![allow(dead_code)]

mod eligibility;
mod outbox;
mod policy;
mod types;

pub(super) use eligibility::queue_item_if_eligible;
pub(crate) use types::CollectionIngestionClient;
pub use types::{
    CollectionEnvelope, PendingCollectionUpload, RepositorySharingMode, RepositorySharingStatus,
};

#[cfg(test)]
mod tests;
