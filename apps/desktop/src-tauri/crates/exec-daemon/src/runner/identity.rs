//! Headless runner Ed25519 identity generation, persistence, and domain-separated signing.

use std::fs;
use std::path::{Path, PathBuf};

use base64::engine::general_purpose::{STANDARD, STANDARD_NO_PAD, URL_SAFE, URL_SAFE_NO_PAD};
use base64::Engine as _;
use ring::rand::SystemRandom;
use ring::signature::{Ed25519KeyPair, KeyPair, UnparsedPublicKey, ED25519};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::secrets_file::{read_private_file, write_private_atomic, VaultError};

pub const POP_DOMAIN_PREFIX: &str = "exec-runner-pop-v1";
pub const SSH_HELLO_DOMAIN_PREFIX: &str = "exec-ssh-hello-v1";
const MAX_IDENTITY_BYTES: u64 = 16 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredIdentityMeta {
    version: u8,
    runner_instance_id: String,
    public_key: String,
    key_fingerprint: String,
}

pub struct RunnerIdentity {
    runner_instance_id: String,
    public_key_b64: String,
    key_fingerprint: String,
    keypair: Ed25519KeyPair,
}

impl RunnerIdentity {
    pub fn load_or_create(data_root: &Path) -> Result<Self, String> {
        let dir = ensure_runner_dir(data_root)?;
        let pk8_path = dir.join("identity.pk8");
        let meta_path = dir.join("identity.json");
        if fs::symlink_metadata(&pk8_path).is_ok() {
            let pk8 = read_private_file(&pk8_path, MAX_IDENTITY_BYTES)
                .map_err(|e| format!("runner_identity_read_failed:{}", e.code()))?;
            let keypair = Ed25519KeyPair::from_pkcs8(&pk8)
                .map_err(|_| "runner_identity_invalid_pkcs8".to_string())?;
            let derived = Self::from_keypair(keypair);
            if let Ok(raw_meta) = read_private_file(&meta_path, MAX_IDENTITY_BYTES) {
                if let Ok(meta) = serde_json::from_slice::<StoredIdentityMeta>(&raw_meta) {
                    if meta.runner_instance_id != derived.runner_instance_id
                        || meta.public_key != derived.public_key_b64
                    {
                        return Err("runner_identity_metadata_mismatch".into());
                    }
                    return Ok(derived);
                }
            }
            derived.persist_meta(&dir, &meta_path)?;
            return Ok(derived);
        }
        let rng = SystemRandom::new();
        let pk8_doc = Ed25519KeyPair::generate_pkcs8(&rng)
            .map_err(|_| "runner_identity_keygen_failed".to_string())?;
        write_private_atomic(&dir, &pk8_path, pk8_doc.as_ref())
            .map_err(|e| format!("runner_identity_write_failed:{}", e.code()))?;
        let pk8 = read_private_file(&pk8_path, MAX_IDENTITY_BYTES)
            .map_err(|e| format!("runner_identity_read_failed:{}", e.code()))?;
        let keypair = Ed25519KeyPair::from_pkcs8(&pk8)
            .map_err(|_| "runner_identity_invalid_pkcs8".to_string())?;
        let identity = Self::from_keypair(keypair);
        identity.persist_meta(&dir, &meta_path)?;
        Ok(identity)
    }

    fn from_keypair(keypair: Ed25519KeyPair) -> Self {
        let pub_bytes = keypair.public_key().as_ref();
        let digest = Sha256::digest(pub_bytes);
        let hex_prefix: String = digest[..16].iter().map(|b| format!("{b:02x}")).collect();
        let runner_instance_id = format!("runinst_{hex_prefix}");
        let public_key_b64 = STANDARD_NO_PAD.encode(pub_bytes);
        let key_fingerprint = format!("SHA256:{}", STANDARD_NO_PAD.encode(digest));
        Self {
            runner_instance_id,
            public_key_b64,
            key_fingerprint,
            keypair,
        }
    }

    fn persist_meta(&self, dir: &Path, meta_path: &Path) -> Result<(), String> {
        let meta = StoredIdentityMeta {
            version: 1,
            runner_instance_id: self.runner_instance_id.clone(),
            public_key: self.public_key_b64.clone(),
            key_fingerprint: self.key_fingerprint.clone(),
        };
        let bytes =
            serde_json::to_vec(&meta).map_err(|_| "runner_identity_encode_failed".to_string())?;
        write_private_atomic(dir, meta_path, &bytes)
            .map_err(|e| format!("runner_identity_meta_write_failed:{}", e.code()))
    }

    pub fn runner_instance_id(&self) -> &str {
        &self.runner_instance_id
    }

    pub fn public_key_base64(&self) -> &str {
        &self.public_key_b64
    }

    pub fn key_fingerprint(&self) -> &str {
        &self.key_fingerprint
    }

    pub fn pop_signing_payload(&self, purpose: &str, enrollment_id: &str, nonce: &str) -> String {
        format!(
            "{POP_DOMAIN_PREFIX}:{purpose}:{enrollment_id}:{}:{nonce}",
            self.runner_instance_id
        )
    }

    pub fn sign_pop(&self, purpose: &str, enrollment_id: &str, nonce: &str) -> String {
        let payload = self.pop_signing_payload(purpose, enrollment_id, nonce);
        STANDARD_NO_PAD.encode(self.keypair.sign(payload.as_bytes()).as_ref())
    }

    pub fn sign_pop_timestamped(&self, purpose: &str, nonce: &str, timestamp_ms: i64) -> String {
        let payload = format!("{POP_DOMAIN_PREFIX}:{purpose}:{nonce}:{timestamp_ms}");
        STANDARD_NO_PAD.encode(self.keypair.sign(payload.as_bytes()).as_ref())
    }

    pub fn ssh_hello_payload(&self, nonce: &str) -> String {
        format!(
            "{SSH_HELLO_DOMAIN_PREFIX}:{}:{nonce}",
            self.runner_instance_id
        )
    }

    pub fn sign_ssh_hello(&self, nonce: &str) -> String {
        let payload = self.ssh_hello_payload(nonce);
        STANDARD_NO_PAD.encode(self.keypair.sign(payload.as_bytes()).as_ref())
    }
}

pub fn verify_ed25519_base64(public_key_b64: &str, message: &[u8], signature_b64: &str) -> bool {
    let Some(pub_bytes) = decode_b64_flexible(public_key_b64, 32) else {
        return false;
    };
    let Some(sig_bytes) = decode_b64_flexible(signature_b64, 64) else {
        return false;
    };
    UnparsedPublicKey::new(&ED25519, pub_bytes)
        .verify(message, &sig_bytes)
        .is_ok()
}

fn decode_b64_flexible(raw: &str, expected_len: usize) -> Option<Vec<u8>> {
    let s = raw.trim();
    if s.is_empty() || s.len() > expected_len * 2 + 8 {
        return None;
    }
    let decoded = if s.contains(['-', '_']) {
        if s.contains('=') {
            URL_SAFE.decode(s)
        } else {
            URL_SAFE_NO_PAD.decode(s)
        }
    } else if s.contains('=') {
        STANDARD.decode(s)
    } else {
        STANDARD_NO_PAD.decode(s)
    }
    .ok()?;
    (decoded.len() == expected_len).then_some(decoded)
}

pub(crate) fn ensure_runner_dir(data_root: &Path) -> Result<PathBuf, String> {
    let dir = data_root.join("runner");
    if let Ok(meta) = fs::symlink_metadata(&dir) {
        if meta.file_type().is_symlink() || !meta.is_dir() {
            return Err(VaultError::InsecurePermissions.code().to_string());
        }
    } else {
        fs::create_dir_all(&dir).map_err(|_| VaultError::IoFailure.code().to_string())?;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o700))
            .map_err(|_| VaultError::IoFailure.code().to_string())?;
    }
    Ok(dir)
}
