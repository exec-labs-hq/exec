//! One immutable creation digest shared by project and personal chat admission.

use super::ledger::NewConversationBinding;
use sha2::{Digest, Sha256};
pub(crate) const CREATION_REQUEST_CONFLICT: &str = "creation_request_conflict";

pub(crate) fn creation_request_hash(
    binding: &NewConversationBinding<'_>,
    purpose: Option<&str>,
    planning: Option<&str>,
) -> String {
    let mut digest = Sha256::new();
    let mut field = |value: Option<&str>| {
        digest.update([u8::from(value.is_some())]);
        let value = value.unwrap_or("");
        digest.update((value.len() as u64).to_be_bytes());
        digest.update(value.as_bytes());
    };
    for value in [
        Some("chat-creation-v1"),
        Some(binding.user_id),
        Some(binding.thread_id),
        Some(binding.id),
        Some(binding.harness_id),
        binding.selected_model_id,
        Some(binding.transcript_protocol),
        purpose,
        planning,
    ] {
        field(value);
    }
    format!("{:x}", digest.finalize())
}
