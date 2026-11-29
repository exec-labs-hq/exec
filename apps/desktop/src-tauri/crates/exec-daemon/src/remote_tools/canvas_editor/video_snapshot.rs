//! A stable, size-limited media snapshot in a private directory for native decoding.

use std::fs::{File, Permissions};
use std::io::{self, Read, Write};
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};

use exec_domain::fs::{pin_regular_file, scoped_write_with, PinnedFile};
use exec_mcp_protocol::tool::{ErrorCode, ToolError};
use ring::digest::{Context, SHA1_FOR_LEGACY_USE_ONLY};

pub(super) const MAX_MEDIA_BYTES: u64 = 100 * 1024 * 1024;
pub(super) const MAX_FRAME_BYTES: u64 = 16 * 1024 * 1024;
pub(super) const MEDIA_EXTENSIONS: &[&str] = &[
    "mp4", "mov", "webm", "mp3", "wav", "m4a", "aac", "aiff", "png", "jpg", "jpeg", "webp",
];

pub(super) struct MediaSnapshot {
    _directory: tempfile::TempDir,
    pub path: PathBuf,
    pub bytes: u64,
}

impl MediaSnapshot {
    pub fn open(root: &Path, relative: &Path, ext: &str) -> Result<Self, ToolError> {
        let input = pin_regular_file(root, relative).ok_or_else(not_found)?;
        Self::from_file(input, ext)
    }

    pub fn from_file(mut input: PinnedFile, ext: &str) -> Result<Self, ToolError> {
        let directory = tempfile::Builder::new()
            .prefix("exec-media-")
            .permissions(Permissions::from_mode(0o700))
            .tempdir()
            .map_err(|_| io_error())?;
        let path = directory.path().join(format!("input.{ext}"));
        let mut output = File::create_new(&path).map_err(|_| io_error())?;
        let bytes = input
            .copy_bounded(MAX_MEDIA_BYTES, &mut output)
            .map_err(|error| {
                if error.kind() == io::ErrorKind::FileTooLarge {
                    ToolError::new(
                        ErrorCode::InvalidArguments,
                        "The media file exceeds 100 MiB.",
                    )
                } else {
                    io_error()
                }
            })?;
        output.flush().map_err(|_| io_error())?;
        Ok(Self {
            _directory: directory,
            path,
            bytes,
        })
    }

    pub fn digest(&self) -> Result<String, ToolError> {
        let mut input = File::open(&self.path).map_err(|_| io_error())?;
        let mut context = Context::new(&SHA1_FOR_LEGACY_USE_ONLY);
        let mut buffer = [0; 32 * 1024];
        loop {
            let read = input.read(&mut buffer).map_err(|_| io_error())?;
            if read == 0 {
                break;
            }
            context.update(&buffer[..read]);
        }
        use std::fmt::Write as _;
        let mut hash = String::with_capacity(40);
        for byte in context.finish().as_ref() {
            write!(&mut hash, "{byte:02x}").map_err(|_| io_error())?;
        }
        Ok(hash)
    }

    pub fn store(&self, root: &Path, relative: &Path) -> Result<(), ToolError> {
        scoped_write_with(root, relative, |output| {
            io::copy(&mut File::open(&self.path)?, output).map(|_| ())
        })
        .map_err(|_| io_error())
    }
}

pub(super) fn not_found() -> ToolError {
    ToolError::new(
        ErrorCode::NotFound,
        "A regular media file was not found in this workspace.",
    )
}

pub(super) fn io_error() -> ToolError {
    ToolError::new(
        ErrorCode::ToolFailed,
        "Could not access the workspace media file.",
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_large_media_before_reading_the_sparse_input() {
        let root = tempfile::tempdir().unwrap();
        let file = root.path().join("clip.mp4");
        File::create(&file)
            .unwrap()
            .set_len(MAX_MEDIA_BYTES + 1)
            .unwrap();
        let outcome = MediaSnapshot::open(root.path(), Path::new("clip.mp4"), "mp4");
        assert_eq!(outcome.err().unwrap().code, ErrorCode::InvalidArguments);
    }

    #[test]
    fn hashes_and_copies_the_verified_media_snapshot() {
        let root = tempfile::tempdir().unwrap();
        std::fs::write(root.path().join("original.wav"), b"abc").unwrap();
        let input = MediaSnapshot::open(root.path(), Path::new("original.wav"), "wav").unwrap();
        std::fs::write(root.path().join("original.wav"), b"edited").unwrap();
        assert_eq!(
            input.digest().unwrap(),
            "a9993e364706816aba3e25717850c26c9cd0d89d"
        );
        assert_eq!(input.bytes, 3);
        input
            .store(root.path(), Path::new("media/import.wav"))
            .unwrap();
        assert_eq!(
            std::fs::read(root.path().join("media/import.wav")).unwrap(),
            b"abc"
        );
    }
}
