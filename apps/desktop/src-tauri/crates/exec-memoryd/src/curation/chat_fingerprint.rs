//! Stable chat fingerprints for checkpoint invalidation and reprocessing.

use crate::fingerprint::chat_fingerprint as fingerprint;

pub fn chat_fingerprint(events: &[(String, String)]) -> String {
    fingerprint(events)
}
