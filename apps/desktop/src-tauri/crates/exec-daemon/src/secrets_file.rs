//! Encrypted 0600 file-backed secret store (`<data_root>/secrets/vault.v1.enc`) for headless Linux runners.

mod io;
mod lookup;

pub(crate) use io::{read_private_file, write_private_atomic, FileLock};

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use ring::aead::{Aad, LessSafeKey, Nonce, UnboundKey, AES_256_GCM, NONCE_LEN};
use ring::rand::{SecureRandom, SystemRandom};
use serde::{Deserialize, Serialize};

use io::verify_not_symlink;

const VAULT_MAGIC: &[u8; 6] = b"EXSV1\0";
const VAULT_AAD: &[u8] = b"exec-secret-vault-v1";
const KEY_LEN: usize = 32;
const MAX_VAULT_BYTES: u64 = 1024 * 1024;
const MAX_SECRET_BYTES: usize = 64 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VaultError {
    InvalidInput,
    InsecurePermissions,
    CorruptOrTampered,
    IoFailure,
}

impl VaultError {
    pub fn code(self) -> &'static str {
        match self {
            Self::InvalidInput => "invalid_secret_input",
            Self::InsecurePermissions => "secret_vault_permissions_invalid",
            Self::CorruptOrTampered => "secret_vault_corrupt",
            Self::IoFailure => "secret_vault_unavailable",
        }
    }
}

impl std::fmt::Display for VaultError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.code())
    }
}

#[derive(Serialize, Deserialize, Default)]
struct VaultPayload {
    version: u8,
    entries: BTreeMap<String, String>,
}

pub struct EncryptedSecretVault {
    secrets_dir: PathBuf,
    key_path: PathBuf,
    vault_path: PathBuf,
    lock_path: PathBuf,
    guard: Mutex<()>,
}

impl EncryptedSecretVault {
    pub fn open(data_root: &Path) -> Self {
        let secrets_dir = data_root.join("secrets");
        Self {
            key_path: secrets_dir.join("vault.key"),
            vault_path: secrets_dir.join("vault.v1.enc"),
            lock_path: secrets_dir.join(".vault.lock"),
            secrets_dir,
            guard: Mutex::new(()),
        }
    }

    pub fn has_vault_file(&self) -> bool {
        fs::symlink_metadata(&self.vault_path)
            .map(|m| m.file_type().is_file())
            .unwrap_or(false)
    }

    pub fn get(&self, service: &str, account: &str) -> Result<Option<String>, VaultError> {
        let map_key = entry_key(service, account)?;
        let _mem = self.guard.lock().unwrap_or_else(|e| e.into_inner());
        verify_not_symlink(&self.vault_path)?;
        if !self.secrets_dir.exists() || !self.vault_path.exists() {
            return Ok(None);
        }
        self.ensure_dir()?;
        let _flock = FileLock::acquire(&self.lock_path)?;
        Ok(self.read_unlocked()?.entries.get(&map_key).cloned())
    }

    pub fn set(
        &self,
        service: &str,
        account: &str,
        secret: Option<&str>,
    ) -> Result<(), VaultError> {
        let map_key = entry_key(service, account)?;
        if secret.is_some_and(|v| v.is_empty() || v.len() > MAX_SECRET_BYTES) {
            return Err(VaultError::InvalidInput);
        }
        let _mem = self.guard.lock().unwrap_or_else(|e| e.into_inner());
        self.ensure_dir()?;
        let _flock = FileLock::acquire(&self.lock_path)?;
        let mut payload = if fs::symlink_metadata(&self.vault_path).is_ok() {
            self.read_unlocked()?
        } else {
            VaultPayload {
                version: 1,
                entries: BTreeMap::new(),
            }
        };
        match secret {
            Some(val) => {
                payload.entries.insert(map_key, val.to_owned());
            }
            None => {
                payload.entries.remove(&map_key);
            }
        }
        payload.version = 1;
        self.write_unlocked(&payload)
    }

    fn ensure_dir(&self) -> Result<(), VaultError> {
        if let Ok(meta) = fs::symlink_metadata(&self.secrets_dir) {
            if meta.file_type().is_symlink() || !meta.is_dir() {
                return Err(VaultError::InsecurePermissions);
            }
        } else {
            fs::create_dir_all(&self.secrets_dir).map_err(|_| VaultError::IoFailure)?;
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&self.secrets_dir, fs::Permissions::from_mode(0o700))
                .map_err(|_| VaultError::IoFailure)?;
        }
        Ok(())
    }

    fn load_or_create_master_key(&self) -> Result<[u8; KEY_LEN], VaultError> {
        if fs::symlink_metadata(&self.key_path).is_err() {
            let mut key = [0u8; KEY_LEN];
            SystemRandom::new()
                .fill(&mut key)
                .map_err(|_| VaultError::IoFailure)?;
            write_private_atomic(&self.secrets_dir, &self.key_path, &key)?;
        }
        read_private_file(&self.key_path, KEY_LEN as u64)?
            .try_into()
            .map_err(|_| VaultError::CorruptOrTampered)
    }

    fn read_unlocked(&self) -> Result<VaultPayload, VaultError> {
        let key_bytes = self.load_or_create_master_key()?;
        let raw = read_private_file(&self.vault_path, MAX_VAULT_BYTES)?;
        if raw.len() < VAULT_MAGIC.len() + NONCE_LEN + AES_256_GCM.tag_len()
            || &raw[..VAULT_MAGIC.len()] != VAULT_MAGIC
        {
            return Err(VaultError::CorruptOrTampered);
        }
        let nonce = Nonce::try_assume_unique_for_key(
            &raw[VAULT_MAGIC.len()..VAULT_MAGIC.len() + NONCE_LEN],
        )
        .map_err(|_| VaultError::CorruptOrTampered)?;
        let mut in_out = raw[VAULT_MAGIC.len() + NONCE_LEN..].to_vec();
        let key = LessSafeKey::new(
            UnboundKey::new(&AES_256_GCM, &key_bytes).map_err(|_| VaultError::CorruptOrTampered)?,
        );
        let plain = key
            .open_in_place(nonce, Aad::from(VAULT_AAD), &mut in_out)
            .map_err(|_| VaultError::CorruptOrTampered)?;
        let parsed: VaultPayload =
            serde_json::from_slice(plain).map_err(|_| VaultError::CorruptOrTampered)?;
        (parsed.version == 1)
            .then_some(parsed)
            .ok_or(VaultError::CorruptOrTampered)
    }

    fn write_unlocked(&self, payload: &VaultPayload) -> Result<(), VaultError> {
        let key_bytes = self.load_or_create_master_key()?;
        let mut ciphertext = serde_json::to_vec(payload).map_err(|_| VaultError::IoFailure)?;
        if ciphertext.len() as u64 > MAX_VAULT_BYTES {
            return Err(VaultError::InvalidInput);
        }
        let mut nonce_bytes = [0u8; NONCE_LEN];
        SystemRandom::new()
            .fill(&mut nonce_bytes)
            .map_err(|_| VaultError::IoFailure)?;
        let key = LessSafeKey::new(
            UnboundKey::new(&AES_256_GCM, &key_bytes).map_err(|_| VaultError::IoFailure)?,
        );
        key.seal_in_place_append_tag(
            Nonce::assume_unique_for_key(nonce_bytes),
            Aad::from(VAULT_AAD),
            &mut ciphertext,
        )
        .map_err(|_| VaultError::IoFailure)?;
        let mut out = Vec::with_capacity(VAULT_MAGIC.len() + NONCE_LEN + ciphertext.len());
        out.extend_from_slice(VAULT_MAGIC);
        out.extend_from_slice(&nonce_bytes);
        out.extend_from_slice(&ciphertext);
        write_private_atomic(&self.secrets_dir, &self.vault_path, &out)
    }
}

fn entry_key(service: &str, account: &str) -> Result<String, VaultError> {
    let (s, a) = (service.trim(), account.trim());
    if s.is_empty()
        || a.is_empty()
        || s.len() > 128
        || a.len() > 256
        || s.contains('\u{1f}')
        || a.contains('\u{1f}')
    {
        return Err(VaultError::InvalidInput);
    }
    Ok(format!("{s}\u{1f}{a}"))
}
