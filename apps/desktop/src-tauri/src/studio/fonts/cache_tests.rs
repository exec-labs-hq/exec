use super::*;

struct Fixture {
    directory: std::path::PathBuf,
}

impl Fixture {
    fn new() -> Self {
        let directory =
            std::env::temp_dir().join(format!("exec-studio-font-cache-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&directory).unwrap();
        Self {
            directory: directory.canonicalize().unwrap(),
        }
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.directory);
    }
}

#[test]
fn conflicting_cached_bytes_are_preserved_and_refused() {
    let fixture = Fixture::new();
    let bytes = b"already normalized face";
    let file = publish(&fixture.directory, bytes).unwrap();
    let path = fixture.directory.join(&file);
    std::fs::write(&path, b"different bytes").unwrap();
    assert!(publish(&fixture.directory, bytes).is_err());
    assert_eq!(std::fs::read(path).unwrap(), b"different bytes");
}

#[cfg(unix)]
#[test]
fn cached_symlink_never_changes_its_external_target() {
    let fixture = Fixture::new();
    let bytes = b"already normalized face";
    let file = publish(&fixture.directory, bytes).unwrap();
    let path = fixture.directory.join(&file);
    std::fs::remove_file(&path).unwrap();
    let external = fixture.directory.join("external");
    std::fs::write(&external, b"preserve this data").unwrap();
    std::os::unix::fs::symlink(&external, &path).unwrap();
    assert!(publish(&fixture.directory, bytes).is_err());
    assert_eq!(std::fs::read(external).unwrap(), b"preserve this data");
}
