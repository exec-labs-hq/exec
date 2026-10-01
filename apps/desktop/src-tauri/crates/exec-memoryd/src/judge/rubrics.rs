//! Static classifier instructions and request builders.
//!
//! Untrusted chat and memory content is placed only in request state, never in
//! these instructions. Static instruction changes therefore invalidate cache keys.

mod definitions;
mod requests;
#[cfg(test)]
mod tests;

pub use definitions::{
    hash_static, rubric_hash, StaticQuestion, EVENT_ROLES, EVENT_ROLE_LABELS, INTAKE, RELATION,
    SEARCH_RELEVANCE, TRIAGE,
};
pub use requests::{event_roles, intake, relation, search_relevance, triage};
