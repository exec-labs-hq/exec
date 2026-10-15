use std::fs;
use std::io::Write;

use super::*;

struct Fixture(PathBuf);
impl Fixture {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!("studio-publish-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&path).unwrap();
        Self(path.canonicalize().unwrap())
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn a_refused_final_publication_cleans_the_admitted_created_inode() {
    let fixture = Fixture::new();
    let name = uuid::Uuid::new_v4().to_string();
    let result = OwnedFile::create_with(&fixture.0, Path::new(&name), b"abc", |path| {
        fs::OpenOptions::new()
            .append(true)
            .open(path)
            .unwrap()
            .write_all(b"d")
            .unwrap();
    });
    assert!(result.is_err());
    assert!(
        !fixture.0.join(name).exists(),
        "failed publication must release its owned file"
    );
}

#[test]
fn an_unwinding_publication_cleans_the_still_owned_created_inode() {
    let fixture = Fixture::new();
    let name = uuid::Uuid::new_v4().to_string();
    let result = std::panic::catch_unwind(|| {
        let _ = OwnedFile::create_with(&fixture.0, Path::new(&name), b"abc", |_| {
            panic!("injected publication failure")
        });
    });
    assert!(result.is_err());
    assert!(
        !fixture.0.join(name).exists(),
        "unwinding publication must retain cleanup ownership"
    );
}

#[test]
fn a_foreign_replacement_at_publication_is_preserved() {
    let fixture = Fixture::new();
    let name = uuid::Uuid::new_v4().to_string();
    let result = OwnedFile::create_with(&fixture.0, Path::new(&name), b"owned", |path| {
        fs::remove_file(path).unwrap();
        fs::write(path, b"foreign").unwrap();
    });
    assert!(result.is_err());
    assert_eq!(fs::read(fixture.0.join(name)).unwrap(), b"foreign");
}
