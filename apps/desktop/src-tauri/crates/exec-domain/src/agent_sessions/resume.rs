//! Reopening a session, and the revalidation every reopen has to survive.
//!
//! ## The rule
//!
//! A row is a claim made at scan time. An action is taken now. Between the two
//! the file can have been rewritten, replaced, deleted, or swapped for a
//! symbolic link pointing somewhere else entirely. So nothing here trusts the
//! snapshot: the token resolves to a row, the row's source is reopened, and the
//! file behind the open descriptor is compared with the fingerprint that was
//! recorded. A mismatch is `source_changed` and a request to refresh, not a
//! best-effort continue.
//!
//! ## What the renderer supplies
//!
//! An opaque token and a thread id. Not a path, not a program, not an argument,
//! not a working directory, not an environment. A Terminal resume hands back a
//! ticket; only this process can turn that ticket into a command line.

mod leases;
mod source;
mod tickets;

pub use leases::SessionLeases;
pub use source::{
    ensure_resumable, provider_roots, revalidate_database_session, revalidate_source,
    row_for_token, validated_session_id,
};
pub use tickets::{ResumeTicket, TicketBook};

#[cfg(test)]
mod lease_tests;
#[cfg(test)]
mod tests;
