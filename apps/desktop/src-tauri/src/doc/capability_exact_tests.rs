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
