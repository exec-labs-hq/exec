//! Classify and read one regular file through a single owned descriptor.
//!
//! The no-follow walk opens the file once. Size, classification, content and the content hash all
//! come from that handle, so a link or parent swapped in afterwards cannot change what was read.
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

use sha2::{Digest, Sha256};

use super::inspection::{classify, language_for_path, EDITABLE_LIMIT, SNIFF};
use super::readable::relative_regular_file;
use super::{ContentKind, FileMetadata, FileMode};

/// What one open handle held at the moment it was read.
#[derive(Debug, Clone)]
pub struct HandleRead {
    pub metadata: FileMetadata,
    /// Present only for editable text that was read completely.
    pub content: Option<String>,
    /// Lowercase hex SHA-256 of `content`.
    pub sha256: Option<String>,
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/// `None` when the plain relative path is not a regular, readable file reached without a link.
/// `path` is kept in the metadata only as the caller's own label, never re-opened.
pub fn read_regular_file(root: &Path, relative: &Path) -> Option<HandleRead> {
    let mut file = relative_regular_file(root, relative)?;
    read_open_file(&mut file, relative)
}

/// The same classification and read for a descriptor the caller already pinned.
pub(super) fn read_open_file(file: &mut std::fs::File, relative: &Path) -> Option<HandleRead> {
    let length = file.metadata().ok()?.len();
    let modified_at = file
        .metadata()
        .ok()?
        .modified()
        .ok()
        .and_then(|value| value.duration_since(std::time::UNIX_EPOCH).ok())
        .map_or(0, |value| {
            value.as_millis().min(u128::from(u64::MAX)) as u64
        });
    let mut prefix = vec![0_u8; SNIFF.min(usize::try_from(length).ok()?)];
    let read = file.read(&mut prefix).ok()?;
    prefix.truncate(read);
    let (content_kind, mode) = classify(&prefix, length);
    let (content, sha256) = if mode == FileMode::Editable {
        file.seek(SeekFrom::Start(0)).ok()?;
        let mut bytes = Vec::new();
        file.by_ref()
            .take(EDITABLE_LIMIT + 1)
            .read_to_end(&mut bytes)
            .ok()?;
        match String::from_utf8(bytes) {
            Ok(text) if text.len() as u64 <= EDITABLE_LIMIT => {
                let hash = sha256_hex(text.as_bytes());
                (Some(text), Some(hash))
            }
            _ => (None, None),
        }
    } else {
        (None, None)
    };
    let editable = content.is_some();
    Some(HandleRead {
        metadata: FileMetadata {
            path: String::new(),
            name: relative.file_name()?.to_str()?.to_string(),
            size: length,
            modified_at,
            language: language_for_path(relative).into(),
            content_kind: if editable {
                ContentKind::Text
            } else {
                content_kind
            },
            mode: if editable || mode != FileMode::Editable {
                mode
            } else {
                FileMode::Binary
            },
        },
        content,
        sha256,
    })
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;

    #[test]
    fn reads_classification_content_and_hash_from_one_handle() {
        let root = tempfile::tempdir().unwrap();
        std::fs::write(root.path().join("a.md"), "hello").unwrap();
        std::fs::write(root.path().join("b.bin"), [0, 1, 2]).unwrap();
        let text = read_regular_file(root.path(), Path::new("a.md")).unwrap();
        assert_eq!(text.content.as_deref(), Some("hello"));
        assert_eq!(text.sha256.as_deref(), Some(sha256_hex(b"hello").as_str()));
        assert_eq!(text.metadata.language, "markdown");
        let binary = read_regular_file(root.path(), Path::new("b.bin")).unwrap();
        assert!(binary.content.is_none() && binary.metadata.mode == FileMode::Binary);
    }

    #[test]
    fn links_fifos_and_swapped_parents_are_never_followed() {
        let root = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        std::fs::write(outside.path().join("s.txt"), "secret").unwrap();
        std::fs::create_dir(root.path().join("d")).unwrap();
        std::fs::write(root.path().join("d/f.txt"), "inside").unwrap();
        symlink(outside.path().join("s.txt"), root.path().join("leaf.txt")).unwrap();
        assert!(read_regular_file(root.path(), Path::new("leaf.txt")).is_none());
        let fifo = std::ffi::CString::new(root.path().join("p").to_str().unwrap()).unwrap();
        assert_eq!(unsafe { libc::mkfifo(fifo.as_ptr(), 0o600) }, 0);
        assert!(read_regular_file(root.path(), Path::new("p")).is_none());
        std::fs::rename(root.path().join("d"), root.path().join("moved")).unwrap();
        symlink(outside.path(), root.path().join("d")).unwrap();
        assert!(read_regular_file(root.path(), Path::new("d/f.txt")).is_none());
    }
}
