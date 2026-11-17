//! The one definition of an acceptable Figma `.fig` file, for what Exec writes and what it reads.
use std::path::Path;

use exec_domain::reliability::ServiceError;

use super::{checked_file::CheckedFile, host::errors};

/// Matches the host's blob exchange ceiling, so no accepted archive could fail to cross it.
pub(super) const MAX_FIG_BYTES: usize = 256 * 1024 * 1024;

/// Called only for a path retained from a native chooser. Content is checked before any host work.
pub(super) fn read_selected(path: &Path) -> Result<Vec<u8>, ServiceError> {
    if !path.is_absolute() || path.to_str().is_none_or(|path| path.len() > 4096) {
        return Err(errors::invalid());
    }
    let parent = path.parent().ok_or_else(errors::invalid)?;
    let name = path.file_name().ok_or_else(errors::invalid)?;
    let bytes =
        CheckedFile::open(parent, Path::new(name), MAX_FIG_BYTES, None)?.read(MAX_FIG_BYTES)?;
    check_archive(&bytes)?;
    Ok(bytes)
}

/// A `.fig` is a zip container or the bare `fig-kiwi` stream; anything else is not one.
pub(super) fn check_archive(bytes: &[u8]) -> Result<(), ServiceError> {
    if bytes.starts_with(b"PK\x03\x04") || bytes.starts_with(b"fig-kiwi") {
        Ok(())
    } else {
        Err(errors::invalid())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_zip_and_kiwi_containers_only() {
        assert!(check_archive(b"PK\x03\x04rest").is_ok());
        assert!(check_archive(b"fig-kiwirest").is_ok());
        for bytes in [&b""[..], b"PK", b"\x89PNG\r\n", b"fig-wire", b"%PDF-1.7"] {
            assert!(check_archive(bytes).is_err());
        }
    }

    #[test]
    fn a_selected_file_is_read_only_when_it_is_an_absolute_archive() {
        // A native chooser returns canonical paths; a symlinked temp root is not one.
        let root = std::fs::canonicalize(std::env::temp_dir()).unwrap();
        let dir = root.join(format!("exec-fig-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let zip = dir.join("a.fig");
        let png = dir.join("b.fig");
        std::fs::write(&zip, b"PK\x03\x04body").unwrap();
        std::fs::write(&png, b"\x89PNG\r\n\x1a\n").unwrap();
        assert_eq!(read_selected(&zip).unwrap(), b"PK\x03\x04body");
        assert!(read_selected(&png).is_err());
        assert!(read_selected(std::path::Path::new("a.fig")).is_err());
        assert!(read_selected(&dir.join("missing.fig")).is_err());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
