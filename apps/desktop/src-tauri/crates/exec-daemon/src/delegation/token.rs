use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use serde::{Deserialize, Serialize};

use super::{unavailable, DelegatedActor, DelegationAuthority, MAX_CAPABILITY_BYTES};
use crate::file_signing::hmac_sha256;

#[derive(Deserialize, Eq, PartialEq, Serialize)]
pub(super) struct Claims {
    pub(super) id: String,
    user_id: String,
    organization_id: Option<String>,
    organization_role: Option<String>,
    worker_id: String,
    generation: i64,
    run_id: String,
    thread_id: String,
    parent_conversation_id: String,
    conversation_id: Option<String>,
    may_delegate: bool,
    #[serde(default)]
    root: bool,
    expires_at_ms: i64,
}

impl DelegationAuthority {
    pub(super) fn sign(
        &self,
        actor: &DelegatedActor,
    ) -> Result<String, exec_domain::reliability::ServiceError> {
        let body = serde_json::to_vec(&Claims::from(actor)).map_err(|_| unavailable())?;
        let body = URL_SAFE_NO_PAD.encode(body);
        let signature = URL_SAFE_NO_PAD.encode(hmac_sha256(&self.signing_key, body.as_bytes()));
        Ok(format!("v1.{body}.{signature}"))
    }

    pub(super) fn verify_token(&self, token: &str) -> Option<Claims> {
        if token.is_empty() || token.len() > MAX_CAPABILITY_BYTES {
            return None;
        }
        let mut parts = token.split('.');
        let (Some("v1"), Some(body), Some(signature), None) =
            (parts.next(), parts.next(), parts.next(), parts.next())
        else {
            return None;
        };
        let expected = hmac_sha256(&self.signing_key, body.as_bytes());
        let supplied = URL_SAFE_NO_PAD.decode(signature).ok()?;
        constant_time_equal(&expected, &supplied)
            .then(|| URL_SAFE_NO_PAD.decode(body).ok())
            .flatten()
            .and_then(|decoded| serde_json::from_slice(&decoded).ok())
    }
}

impl From<&DelegatedActor> for Claims {
    fn from(actor: &DelegatedActor) -> Self {
        Self {
            id: actor.capability_id.clone(),
            user_id: actor.principal.user_id.clone(),
            organization_id: actor.principal.organization_id.clone(),
            organization_role: actor.principal.organization_role.clone(),
            worker_id: actor.worker_id.clone(),
            generation: actor.generation,
            run_id: actor.run_id.clone(),
            thread_id: actor.thread_id.clone(),
            parent_conversation_id: actor.parent_conversation_id.clone(),
            conversation_id: actor.conversation_id.clone(),
            may_delegate: actor.may_delegate,
            root: actor.root,
            expires_at_ms: actor.expires_at_ms,
        }
    }
}

pub(super) fn same_claims(actor: &DelegatedActor, claims: &Claims) -> bool {
    Claims::from(actor) == *claims
}

pub(super) fn constant_time_equal(left: &[u8], right: &[u8]) -> bool {
    // The HMAC output length is fixed and public. Rejecting a differently
    // sized input first prevents zero-padding from becoming an equivalent
    // signature; the fixed-length byte comparison remains timing independent.
    if left.len() != right.len() {
        return false;
    }
    let mut difference = 0_u8;
    for (left, right) in left.iter().zip(right) {
        difference |= left ^ right;
    }
    difference == 0
}

#[cfg(test)]
mod tests {
    use super::constant_time_equal;

    #[test]
    fn signature_comparison_rejects_a_valid_prefix_with_padding() {
        let signature = [7_u8; 32];
        let mut padded = signature.to_vec();
        padded.resize(288, 0);

        assert!(!constant_time_equal(&signature, &padded));
    }
}
