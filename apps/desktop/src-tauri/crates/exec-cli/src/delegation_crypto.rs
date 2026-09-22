use exec_daemon::file_signing;
use zeroize::Zeroizing;

/// Process-local key material derived from one daemon-issued capability.
///
/// The buffer zeroizes on every exit path and is never serialized or logged.
pub(crate) type SecretBytes = Zeroizing<[u8; 32]>;

/// Derive this worker's request-signing key. The algorithm is shared with the
/// daemon in `exec_domain::orchestration::file_signing` so the two sides cannot
/// drift; a stable signing vector guards it in each crate.
pub(crate) fn derive_signing_key(
    capability: &str,
    run_id: &str,
    worker_id: &str,
    generation: u64,
) -> SecretBytes {
    Zeroizing::new(file_signing::derive_request_key(
        capability,
        run_id,
        worker_id,
        generation as i64,
    ))
}

/// HMAC-SHA256, delegated to the shared, audited implementation.
pub(crate) fn hmac_sha256(key: &[u8], message: &[u8]) -> [u8; 32] {
    file_signing::hmac_sha256(key, message)
}
