use super::*;

struct Scratch(std::path::PathBuf);
impl Scratch {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!("exec-doc-exact-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&path).unwrap();
        Self(path.canonicalize().unwrap())
    }
}
impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[cfg(unix)]
#[test]
fn exact_file_grant_cannot_be_redirected_by_a_new_symlink() {
    let dir = Scratch::new();
    let root = dir.0.clone();
    let granted = root.join("granted.png");
    let secret = root.join("secret.png");
    std::fs::write(&granted, b"original").unwrap();
    std::fs::write(&secret, b"secret").unwrap();
    let authorized = granted.canonicalize().unwrap();
    std::fs::remove_file(&granted).unwrap();
    std::os::unix::fs::symlink(&secret, &granted).unwrap();
    assert!(DocumentRegistry::new().mint_exact(&authorized).is_err());
}

#[test]
fn exact_file_grant_reads_the_authorized_file() {
    let dir = Scratch::new();
    let file = dir.0.join("image.png");
    std::fs::write(&file, b"image").unwrap();
    let authorized = file.canonicalize().unwrap();
    let registry = DocumentRegistry::new();
    let source = registry.mint_exact(&authorized).unwrap();
    assert!(
        matches!(registry.read_range(&source.capability_id, 0, 5), ReadOutcome::Bytes(bytes) if bytes == b"image")
    );
}

/// A FIFO swapped in after authorization must be refused, never waited on for a writer.
#[cfg(unix)]
#[test]
fn exact_file_grant_refuses_a_fifo_without_blocking() {
    let dir = Scratch::new();
    let fifo = dir.0.join("swapped.png");
    let name = std::ffi::CString::new(fifo.to_str().unwrap()).unwrap();
    assert_eq!(unsafe { libc::mkfifo(name.as_ptr(), 0o600) }, 0);
    let (sender, receiver) = std::sync::mpsc::channel();
    let path = fifo.canonicalize().unwrap();
    std::thread::spawn(move || {
        let _ = sender.send(DocumentRegistry::new().mint_exact(&path).is_err());
    });
    assert_eq!(
        receiver.recv_timeout(std::time::Duration::from_secs(5)),
        Ok(true),
        "the open must return an error instead of hanging on the FIFO"
    );
}

/// A parent folder replaced by a link after authorization cannot redirect the grant.
#[cfg(unix)]
#[test]
fn exact_file_grant_cannot_be_redirected_through_a_swapped_parent_folder() {
    let dir = Scratch::new();
    let outside = Scratch::new();
    std::fs::create_dir(dir.0.join("out")).unwrap();
    std::fs::write(dir.0.join("out/image.png"), b"inside").unwrap();
    std::fs::write(outside.0.join("image.png"), b"outside").unwrap();
    let authorized = dir.0.join("out/image.png").canonicalize().unwrap();
    std::fs::rename(dir.0.join("out"), dir.0.join("moved")).unwrap();
    std::os::unix::fs::symlink(&outside.0, dir.0.join("out")).unwrap();
    assert!(DocumentRegistry::new().mint_exact(&authorized).is_err());
}

#[cfg(unix)]
fn admitted_of(path: &std::path::Path) -> Admitted {
    use std::os::unix::fs::MetadataExt;
    let metadata = std::fs::metadata(path).unwrap();
    Admitted {
        device: metadata.dev(),
        inode: metadata.ino(),
        size: metadata.len(),
        modified_ns: metadata.mtime() as u128 * 1_000_000_000 + metadata.mtime_nsec() as u128,
    }
}

/// Another file renamed over the admitted path has the same path but not the same inode.
#[cfg(unix)]
#[test]
fn an_admitted_grant_refuses_a_different_file_at_the_same_path() {
    let dir = Scratch::new();
    let file = dir.0.join("doc.png");
    std::fs::write(&file, b"original").unwrap();
    let authorized = file.canonicalize().unwrap();
    let admitted = admitted_of(&authorized);
    assert!(DocumentRegistry::new()
        .mint_admitted(&authorized, &admitted)
        .is_ok());
    std::fs::write(dir.0.join("other.png"), b"original").unwrap();
    std::fs::rename(dir.0.join("other.png"), &file).unwrap();
    assert!(DocumentRegistry::new()
        .mint_admitted(&authorized, &admitted)
        .is_err());
}

/// The same inode rewritten after admission is refused too, since size or time moved.
#[cfg(unix)]
#[test]
fn an_admitted_grant_refuses_a_file_changed_in_place_after_the_check() {
    let dir = Scratch::new();
    let file = dir.0.join("doc.png");
    std::fs::write(&file, b"original").unwrap();
    let authorized = file.canonicalize().unwrap();
    let admitted = admitted_of(&authorized);
    std::thread::sleep(std::time::Duration::from_millis(20));
    std::fs::write(&file, b"changed!").unwrap();
    assert!(DocumentRegistry::new()
        .mint_admitted(&authorized, &admitted)
        .is_err());
}
