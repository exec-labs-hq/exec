//! Encryption-at-rest (feature spec "Encryption Plan" / technical PRD
//! "Encryption-At-Rest").
//!
//! Production storage should wrap a local data-encryption key in the OS vault
//! (macOS Keychain, Windows DPAPI, Linux Secret Service/keyring). Doing the
//! actual platform keychain calls is native-binding work outside this crate's
//! first cut, so `LocalKeyVault` stands in for it today: it generates a
//! random AES-256-GCM key on first run and persists it to a single file under
//! the memory data dir with owner-only permissions. Swapping that file-backed
//! key store for a real OS-vault-backed one only touches `open_or_create_key`
//! — the WAL/segment call sites never change.
//!
//! Whole chunks (WAL batches, snapshot files) are encrypted, never individual
//! fields, so crypto never runs per-memory-node on a hot path.

use aes_gcm::aead::{Aead, KeyInit, OsRng};
use aes_gcm::{Aes256Gcm, Key, Nonce};
use anyhow::{bail, Context, Result};
use rand::RngCore;
use std::fs;
use std::path::{Path, PathBuf};

const KEY_LEN: usize = 32;
const NONCE_LEN: usize = 12;

pub trait Vault: Send + Sync {
    fn encrypt(&self, plaintext: &[u8]) -> Result<Vec<u8>>;
    fn decrypt(&self, ciphertext: &[u8]) -> Result<Vec<u8>>;
    fn enabled(&self) -> bool;
}

/// Dev-mode vault: no-op passthrough, used behind an explicit flag so local
/// development can inspect plaintext files. Never the production default.
pub struct PlaintextVault;

impl Vault for PlaintextVault {
    fn encrypt(&self, plaintext: &[u8]) -> Result<Vec<u8>> {
        Ok(plaintext.to_vec())
    }
    fn decrypt(&self, ciphertext: &[u8]) -> Result<Vec<u8>> {
        Ok(ciphertext.to_vec())
    }
    fn enabled(&self) -> bool {
        false
    }
}

/// File-backed AES-256-GCM vault. Key placeholder for the OS-vault-wrapped key
/// described in the design docs (see module docs above).
pub struct LocalKeyVault {
    cipher: Aes256Gcm,
}

impl LocalKeyVault {
    pub fn open_or_create(key_path: &Path) -> Result<Self> {
        let key_bytes = if key_path.exists() {
            let bytes = fs::read(key_path).context("reading local vault key")?;
            if bytes.len() != KEY_LEN {
                bail!("local vault key at {:?} has unexpected length", key_path);
            }
            bytes
        } else {
            let mut bytes = vec![0u8; KEY_LEN];
            OsRng.fill_bytes(&mut bytes);
            if let Some(parent) = key_path.parent() {
                fs::create_dir_all(parent).context("creating memory data dir")?;
            }
            fs::write(key_path, &bytes).context("writing local vault key")?;
            restrict_permissions(key_path)?;
            bytes
        };
        let key = Key::<Aes256Gcm>::from_slice(&key_bytes);
        Ok(Self {
            cipher: Aes256Gcm::new(key),
        })
    }
}

impl Vault for LocalKeyVault {
    fn encrypt(&self, plaintext: &[u8]) -> Result<Vec<u8>> {
        let mut nonce_bytes = [0u8; NONCE_LEN];
        OsRng.fill_bytes(&mut nonce_bytes);
        let nonce = Nonce::from_slice(&nonce_bytes);
        let ct = self
            .cipher
            .encrypt(nonce, plaintext)
            .map_err(|e| anyhow::anyhow!("encrypt failed: {e}"))?;
        let mut out = Vec::with_capacity(NONCE_LEN + ct.len());
        out.extend_from_slice(&nonce_bytes);
        out.extend_from_slice(&ct);
        Ok(out)
    }

    fn decrypt(&self, ciphertext: &[u8]) -> Result<Vec<u8>> {
        if ciphertext.len() < NONCE_LEN {
            bail!("ciphertext shorter than nonce");
        }
        let (nonce_bytes, ct) = ciphertext.split_at(NONCE_LEN);
        let nonce = Nonce::from_slice(nonce_bytes);
        self.cipher
            .decrypt(nonce, ct)
            .map_err(|e| anyhow::anyhow!("decrypt failed: {e}"))
    }

    fn enabled(&self) -> bool {
        true
    }
}

#[cfg(unix)]
fn restrict_permissions(path: &Path) -> Result<()> {
    use std::os::unix::fs::PermissionsExt;
    let mut perms = fs::metadata(path)?.permissions();
    perms.set_mode(0o600);
    fs::set_permissions(path, perms)?;
    Ok(())
}

#[cfg(not(unix))]
fn restrict_permissions(_path: &Path) -> Result<()> {
    Ok(())
}

pub fn default_key_path(data_dir: &Path) -> PathBuf {
    data_dir.join("vault.key")
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn round_trips_ciphertext() {
        let dir = tempdir().unwrap();
        let key_path = default_key_path(dir.path());
        let vault = LocalKeyVault::open_or_create(&key_path).unwrap();
        let msg = b"hello memory";
        let ct = vault.encrypt(msg).unwrap();
        assert_ne!(ct, msg);
        let pt = vault.decrypt(&ct).unwrap();
        assert_eq!(pt, msg);
    }

    #[test]
    fn reopening_reuses_the_same_key() {
        let dir = tempdir().unwrap();
        let key_path = default_key_path(dir.path());
        let v1 = LocalKeyVault::open_or_create(&key_path).unwrap();
        let ct = v1.encrypt(b"payload").unwrap();
        let v2 = LocalKeyVault::open_or_create(&key_path).unwrap();
        let pt = v2.decrypt(&ct).unwrap();
        assert_eq!(pt, b"payload");
    }

    #[test]
    fn plaintext_vault_is_passthrough_and_reports_disabled() {
        let vault = PlaintextVault;
        assert!(!vault.enabled());
        assert_eq!(vault.encrypt(b"x").unwrap(), b"x");
    }
}
