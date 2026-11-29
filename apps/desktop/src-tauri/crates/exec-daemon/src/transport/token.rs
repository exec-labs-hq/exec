//! The local channel token: minted at boot, stored user-only, verified per
//! connection.
//!
//! The token authenticates the pipe, not a human. It proves the caller can
//! read a file only this user can read, which is the local-machine trust
//! boundary. It is never a Clerk or API credential and never leaves the host.

use std::fs;
use std::io::{self, Read};
use std::path::{Path, PathBuf};

#[cfg(unix)]
use std::os::unix::fs::OpenOptionsExt;

const TOKEN_BYTES: usize = 32;

/// A minted channel token and the user-only file that carries it to a client.
#[derive(Clone)]
pub struct ChannelToken {
    value: String,
    path: PathBuf,
}

impl ChannelToken {
    /// Mints a fresh token and writes it to a user-only file under the data
    /// root, replacing any stale token from a previous daemon.
    pub fn mint(data_root: &Path) -> io::Result<Self> {
        Self::mint_file(data_root.join("execd.token"))
    }

    pub(crate) fn mint_ssh(data_root: &Path) -> io::Result<Self> {
        Self::mint_file(data_root.join("ssh.token"))
    }

    fn mint_file(path: PathBuf) -> io::Result<Self> {
        let value = random_hex(TOKEN_BYTES)?;
        write_user_only(&path, value.as_bytes())?;
        Ok(Self { value, path })
    }

    pub fn value(&self) -> &str {
        &self.value
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Reads the current daemon token only from the private, regular file.
    /// A supervisor never follows a symlink or accepts widened permissions,
    /// preventing another local account from substituting a channel secret.
    pub fn read(data_root: &Path) -> io::Result<String> {
        Self::read_file(&data_root.join("execd.token"))
    }

    pub(crate) fn read_ssh(data_root: &Path) -> io::Result<String> {
        Self::read_file(&data_root.join("ssh.token"))
    }

    fn read_file(path: &Path) -> io::Result<String> {
        let metadata = fs::symlink_metadata(path)?;
        if !metadata.file_type().is_file() || metadata.len() != TOKEN_BYTES as u64 * 2 {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "invalid channel token file",
            ));
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            if metadata.permissions().mode() & 0o077 != 0 {
                return Err(io::Error::new(
                    io::ErrorKind::PermissionDenied,
                    "channel token file is not private",
                ));
            }
        }
        let mut raw = String::with_capacity(TOKEN_BYTES * 2);
        #[cfg(unix)]
        let mut file = fs::OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW)
            .open(path)?;
        #[cfg(not(unix))]
        let mut file = fs::File::open(path)?;
        file.read_to_string(&mut raw)?;
        if raw.len() != TOKEN_BYTES * 2 || !raw.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "invalid channel token",
            ));
        }
        Ok(raw)
    }

    /// Verifies a presented token in length-independent time to avoid leaking
    /// the secret through comparison timing.
    pub fn verify(&self, presented: &str) -> bool {
        constant_time_eq(self.value.as_bytes(), presented.as_bytes())
    }
}

impl Drop for ChannelToken {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.path);
    }
}

fn write_user_only(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let _ = fs::remove_file(path);
    #[cfg(unix)]
    {
        use std::io::Write;
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(path)?;
        file.write_all(bytes)?;
        file.flush()
    }
    #[cfg(not(unix))]
    {
        fs::write(path, bytes)
    }
}

fn random_hex(bytes: usize) -> io::Result<String> {
    let mut buffer = vec![0u8; bytes];
    let mut source = fs::File::open("/dev/urandom")?;
    source.read_exact(&mut buffer)?;
    Ok(buffer.iter().map(|byte| format!("{byte:02x}")).collect())
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (left, right) in a.iter().zip(b.iter()) {
        diff |= left ^ right;
    }
    diff == 0
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch_root() -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "execd-token-{}-{}",
            std::process::id(),
            chrono::Utc::now().timestamp_nanos_opt().unwrap_or_default()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn a_minted_token_verifies_only_itself() {
        let root = scratch_root();
        let token = ChannelToken::mint(&root).unwrap();
        assert!(token.verify(token.value()));
        assert!(!token.verify("not-the-token"));
        assert!(!token.verify(""));
    }

    #[test]
    fn the_token_file_is_user_only() {
        let root = scratch_root();
        let token = ChannelToken::mint(&root).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(token.path()).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }
        let _ = token;
    }

    #[test]
    fn the_current_private_token_can_be_read_by_the_supervisor() {
        let root = scratch_root();
        let token = ChannelToken::mint(&root).unwrap();
        assert_eq!(ChannelToken::read(&root).unwrap(), token.value());
    }
}
