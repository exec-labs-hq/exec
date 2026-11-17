use super::dir::Dir;
use std::{fs, os::unix::fs::PermissionsExt};

#[test]
fn private_reads_restrict_loose_permissions_and_strip_special_bits() {
    let temp = tempfile::tempdir().unwrap();
    let dir = Dir::open(temp.path(), false, true).unwrap();
    let path = temp.path().join("note.md");
    for mode in [0o644, 0o700, 0o4600, 0o2600, 0o1600] {
        fs::write(&path, b"private note").unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(mode)).unwrap();
        assert_eq!(dir.read("note.md", 100).unwrap(), b"private note");
        assert_eq!(
            fs::metadata(&path).unwrap().permissions().mode() & 0o7777,
            0o600
        );
    }
}

// A correctly protected note may be immutable. A read must not attempt a
// metadata write just to reapply permissions it already has.
#[cfg(target_os = "macos")]
#[test]
fn private_reads_accept_correctly_protected_immutable_notes() {
    use std::os::fd::AsRawFd;
    struct Immutable(fs::File);
    impl Drop for Immutable {
        fn drop(&mut self) {
            assert_eq!(unsafe { libc::fchflags(self.0.as_raw_fd(), 0) }, 0);
        }
    }
    let temp = tempfile::tempdir().unwrap();
    let dir = Dir::open(temp.path(), false, true).unwrap();
    let path = temp.path().join("note.md");
    fs::write(&path, b"private note").unwrap();
    fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).unwrap();
    let file = Immutable(fs::File::open(&path).unwrap());
    assert_eq!(
        unsafe { libc::fchflags(file.0.as_raw_fd(), libc::UF_IMMUTABLE) },
        0
    );
    assert_eq!(dir.read("note.md", 100).unwrap(), b"private note");
}
