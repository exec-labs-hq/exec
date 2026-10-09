//! Exclude an older binary that predates the writer lock before legacy cleanup.
use exec_memory_protocol::MemoryProtocolError;
use std::{
    os::unix::fs::{FileTypeExt, MetadataExt},
    path::Path,
    time::Duration,
};

/// Remove only the socket bound by this instance, including after a failed task.
pub struct SocketLease {
    path: std::path::PathBuf,
    device: u64,
    inode: u64,
}
impl Drop for SocketLease {
    fn drop(&mut self) {
        if std::fs::symlink_metadata(&self.path).is_ok_and(|meta| {
            meta.file_type().is_socket() && meta.dev() == self.device && meta.ino() == self.inode
        }) {
            let _ = std::fs::remove_file(&self.path);
        }
    }
}
pub async fn bind(
    path: &Path,
) -> Result<(tokio::net::UnixListener, SocketLease), MemoryProtocolError> {
    if let Some(parent) = path.parent() {
        crate::notes::dir::Dir::open(parent, true, true)
            .map_err(crate::db::note_access::note_error)?;
    }
    let old = std::fs::symlink_metadata(path)
        .ok()
        .map(|m| (m.dev(), m.ino()));
    ensure_no_live_listener(path).await?;
    if let Some(identity) = old {
        let current = std::fs::symlink_metadata(path)
            .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;
        if !current.file_type().is_socket() || (current.dev(), current.ino()) != identity {
            return Err(MemoryProtocolError::Conflict(
                "Memory socket changed during startup".into(),
            ));
        }
        std::fs::remove_file(path).map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;
    }
    let listener = tokio::net::UnixListener::bind(path)
        .map_err(|e| MemoryProtocolError::Internal(format!("Failed to open memory socket: {e}")))?;
    let meta = std::fs::symlink_metadata(path)
        .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;
    let lease = SocketLease {
        path: path.into(),
        device: meta.dev(),
        inode: meta.ino(),
    };
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))
        .map_err(|e| MemoryProtocolError::Internal(e.to_string()))?;
    Ok((listener, lease))
}

pub async fn ensure_no_live_listener(path: &Path) -> Result<(), MemoryProtocolError> {
    match std::fs::symlink_metadata(path) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(MemoryProtocolError::Internal(error.to_string())),
        Ok(meta) if !meta.file_type().is_socket() || meta.uid() != unsafe { libc::geteuid() } => {
            return Err(MemoryProtocolError::Unauthorized(
                "Unsafe memory socket path".into(),
            ))
        }
        Ok(_) => {}
    }
    match tokio::time::timeout(
        Duration::from_millis(500),
        tokio::net::UnixStream::connect(path),
    )
    .await
    {
        Ok(Err(error))
            if matches!(
                error.kind(),
                std::io::ErrorKind::NotFound | std::io::ErrorKind::ConnectionRefused
            ) =>
        {
            Ok(())
        }
        _ => Err(MemoryProtocolError::ServiceUnavailable(
            "A previous memory process is still running".into(),
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn live_legacy_socket_is_preserved_and_stale_socket_is_allowed() {
        let tmp = tempfile::tempdir().unwrap();
        let path = tmp.path().join("memory.sock");
        let listener = tokio::net::UnixListener::bind(&path).unwrap();
        assert!(ensure_no_live_listener(&path).await.is_err());
        assert!(path.exists());
        drop(listener);
        assert!(ensure_no_live_listener(&path).await.is_ok());
        std::fs::remove_file(&path).unwrap();
        std::fs::write(&path, b"keep").unwrap();
        assert!(ensure_no_live_listener(&path).await.is_err());
        assert_eq!(std::fs::read(&path).unwrap(), b"keep");
    }
}
