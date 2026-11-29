//! Owned private directories for per-run Unix sockets.

use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};

pub(super) struct RelaySocket {
    directory: Option<tempfile::TempDir>,
    path: PathBuf,
}

impl RelaySocket {
    pub(super) fn prepare(requested_path: &Path) -> Result<Self, String> {
        let requested_parent = requested_path.parent().ok_or("relay_directory_missing")?;
        let parent = if requested_path.as_os_str().len() <= 64 {
            requested_parent
        } else {
            Path::new("/tmp")
        };
        let directory = tempfile::Builder::new()
            .prefix("exec-relay-")
            .permissions(std::fs::Permissions::from_mode(0o700))
            .tempdir_in(parent)
            .map_err(|_| "relay_directory_failed")?;
        let path = directory.path().join("relay.sock");
        if path.as_os_str().len() > 92 {
            return Err("relay_path_too_long".into());
        }
        Ok(Self {
            directory: Some(directory),
            path,
        })
    }

    pub(super) fn set_permissions(&self) -> Result<(), String> {
        std::fs::set_permissions(&self.path, std::fs::Permissions::from_mode(0o600))
            .map_err(|_| "relay_socket_permission_failed".into())
    }

    pub(super) fn path(&self) -> &Path {
        &self.path
    }

    pub(super) fn cleanup(&mut self) {
        if let Some(directory) = self.directory.take() {
            if directory.close().is_err() {
                tracing::warn!(target: "sandbox", code = "relay_socket_cleanup_failed", "Could not remove sandbox relay socket");
            }
        }
    }
}

impl Drop for RelaySocket {
    fn drop(&mut self) {
        self.cleanup();
    }
}
