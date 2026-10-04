//! Safe reads of `.exec` Markdown files, and a cache of parsed files keyed by
//! identity.
//!
//! The board and the review list re-read every few seconds. A file whose
//! size, modification time, change time, and inode are all unchanged is not
//! read or parsed again. A cache is only a memo: dropping it changes speed,
//! never results.

use std::collections::HashMap;
use std::fs::{File, Metadata};
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::UNIX_EPOCH;

/// Largest `.exec` Markdown file read. A larger file is unreadable.
pub const MAX_FILE_BYTES: u64 = 64 * 1024;

/// Past this many entries a cache starts over rather than tracking age.
const MAX_CACHED_FILES: usize = 4096;

/// What identifies one version of a file on disk.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Stamp {
    len: u64,
    modified_ns: u128,
    changed_ns: i128,
    inode: u64,
}

impl Stamp {
    fn of(metadata: &Metadata) -> Self {
        let modified_ns = metadata
            .modified()
            .ok()
            .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
            .map_or(0, |duration| duration.as_nanos());
        #[cfg(unix)]
        let (changed_ns, inode) = {
            use std::os::unix::fs::MetadataExt;
            (
                i128::from(metadata.ctime()) * 1_000_000_000 + i128::from(metadata.ctime_nsec()),
                metadata.ino(),
            )
        };
        #[cfg(not(unix))]
        let (changed_ns, inode) = (0, 0);
        Self {
            len: metadata.len(),
            modified_ns,
            changed_ns,
            inode,
        }
    }
}

/// One parsed version of a file.
#[derive(Debug)]
pub struct ParsedFile<T> {
    stamp: Stamp,
    pub value: T,
}

impl<T> ParsedFile<T> {
    /// Nanoseconds since the epoch of the last content change.
    pub fn modified_ns(&self) -> u128 {
        self.stamp.modified_ns
    }

    /// Changes whenever the file does. The renderer uses it to reload an open file.
    pub fn revision(&self) -> String {
        let stamp = self.stamp;
        format!(
            "{:x}-{:x}-{:x}",
            stamp.len, stamp.modified_ns, stamp.changed_ns
        )
    }
}

/// Parsed files by path. Each file format keeps its own cache, because a
/// path parses to one type only.
pub struct FileCache<T> {
    entries: Mutex<HashMap<PathBuf, Arc<ParsedFile<T>>>>,
    #[cfg(test)]
    pub(crate) reads: std::sync::atomic::AtomicUsize,
}

impl<T> Default for FileCache<T> {
    fn default() -> Self {
        Self {
            entries: Mutex::new(HashMap::new()),
            #[cfg(test)]
            reads: std::sync::atomic::AtomicUsize::new(0),
        }
    }
}

impl<T> FileCache<T> {
    /// Parse `path`, reusing the last parse when the file is unchanged.
    ///
    /// `parse` receives the text, or `None` when the file is too large or not
    /// UTF-8; that result is cached like any other. `NotFound` means there is
    /// no such file. `InvalidInput` means a link or a non-regular file, which
    /// callers skip.
    pub fn load(
        &self,
        path: &Path,
        parse: impl FnOnce(Option<&str>) -> T,
    ) -> io::Result<Arc<ParsedFile<T>>> {
        let mut file = open_regular(path)?;
        let stamp = Stamp::of(&file.metadata()?);
        if let Some(cached) = self.lock().get(path) {
            if cached.stamp == stamp {
                return Ok(Arc::clone(cached));
            }
        }
        #[cfg(test)]
        self.reads
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let text = read_text(&mut file).ok();
        let parsed = Arc::new(ParsedFile {
            stamp,
            value: parse(text.as_deref()),
        });
        let mut entries = self.lock();
        if entries.len() >= MAX_CACHED_FILES {
            entries.clear();
        }
        entries.insert(path.to_path_buf(), Arc::clone(&parsed));
        Ok(parsed)
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<PathBuf, Arc<ParsedFile<T>>>> {
        // The map holds plain values, so a panic elsewhere cannot leave it torn.
        self.entries
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

/// The full text of a regular, non-link, UTF-8 file of at most 64 KiB.
pub fn read_regular_text(path: &Path) -> io::Result<String> {
    read_text(&mut open_regular(path)?)
}

fn read_text(file: &mut File) -> io::Result<String> {
    let mut bytes = Vec::new();
    file.take(MAX_FILE_BYTES + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_FILE_BYTES {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "file is too large",
        ));
    }
    String::from_utf8(bytes)
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "file is not text"))
}

/// Open without following a final link and without blocking on a FIFO, then
/// check the opened file itself, so nothing can be swapped in between.
fn open_regular(path: &Path) -> io::Result<File> {
    let not_regular = || io::Error::new(io::ErrorKind::InvalidInput, "not a regular file");
    #[cfg(unix)]
    let file = {
        use std::os::unix::fs::OpenOptionsExt;
        File::options()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(path)
            .map_err(|error| match error.raw_os_error() {
                // ELOOP: a link. ENXIO: a socket, which cannot be opened.
                Some(libc::ELOOP | libc::ENXIO) => not_regular(),
                _ => error,
            })?
    };
    #[cfg(not(unix))]
    let file = {
        if std::fs::symlink_metadata(path)?.file_type().is_symlink() {
            return Err(not_regular());
        }
        File::open(path)?
    };
    if !file.metadata()?.is_file() {
        return Err(not_regular());
    }
    Ok(file)
}
