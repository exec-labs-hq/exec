//! Opaque handles that let the webview read one document and nothing else.
//!
//! The webview never receives a path. It receives an unguessable capability id,
//! and the protocol handler serves bytes by reading the file descriptor that was
//! open when the capability was minted.
//!
//! That indirection is not ceremony, it is the correctness property. A protocol
//! that took a path would re-resolve that path on every range request, so a file
//! replaced between two requests would hand the viewer a document assembled from
//! two different files.
//!
//! A descriptor alone does not finish the job, and it is worth being precise
//! about why. It defeats the *rename* form of replacement, which is what a save
//! from a careful editor looks like: the directory entry is swapped, the old
//! inode stays reachable, and reads continue to see the document that was
//! opened. It does not defeat the *truncate* form, where a writer reopens the
//! same inode and overwrites it in place. Nothing a reader can do prevents that.
//!
//! So the descriptor is paired with an identity recorded at mint time and
//! rechecked on every read. Replacement is prevented where it can be, and
//! detected where it cannot, and a detected change becomes an honest "this file
//! changed" message instead of a document silently assembled from two versions.
//!
//! Registration is bounded, and the bound refuses new work rather than evicting
//! old work. Evicting the least recently *read* capability would revoke a
//! document whose tab is still open and still on screen, turning a resource
//! bound into data loss from the reader's point of view. A capability is a lease
//! held by an open tab, and only that tab may end it.

use std::collections::HashMap;
use std::fs::File;
use std::path::Path;
use std::sync::{Arc, Mutex};

use serde::Serialize;

use crate::doc::classify::{classify_handle, extension_of, DocumentFormat, ViewerKind};
use crate::fs::ensure_registered_path;
use crate::reliability::ServiceError;

/// Opens for reading without waiting on a writer or following a final link, so a FIFO or link that
/// replaced the authorized file is refused (by the checks below) instead of hanging the worker.
fn open_nonblocking(path: &Path) -> Option<File> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        std::fs::OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NONBLOCK | libc::O_NOFOLLOW)
            .open(path)
            .ok()
    }
    #[cfg(not(unix))]
    {
        File::open(path).ok()
    }
}

/// The path the operating system says an open descriptor actually refers to.
///
/// Validating the path we intended to open is not enough. Resolving a path and
/// opening it are two operations, and between them an ancestor directory can be
/// replaced with a link pointing somewhere else entirely, so the descriptor we
/// end up holding need not be the file that passed the check.
///
/// Asking the kernel to name the descriptor removes the race instead of
/// narrowing it, because the answer describes the handle already in hand rather
/// than a path that might be re-resolved differently a moment later.
#[cfg(target_os = "macos")]
fn path_of_open_file(file: &File) -> Option<std::path::PathBuf> {
    use std::ffi::OsStr;
    use std::os::unix::ffi::OsStrExt;
    use std::os::unix::io::AsRawFd;

    let mut buffer = [0_u8; libc::PATH_MAX as usize];
    // Safety: the buffer is PATH_MAX bytes, which is the size `F_GETPATH`
    // documents as required, and the descriptor is valid for the borrow.
    let result = unsafe {
        libc::fcntl(
            file.as_raw_fd(),
            libc::F_GETPATH,
            buffer.as_mut_ptr().cast::<libc::c_char>(),
        )
    };
    if result == -1 {
        return None;
    }
    let end = buffer.iter().position(|byte| *byte == 0)?;
    Some(std::path::PathBuf::from(OsStr::from_bytes(&buffer[..end])))
}

#[cfg(target_os = "linux")]
fn path_of_open_file(file: &File) -> Option<std::path::PathBuf> {
    use std::os::unix::io::AsRawFd;
    std::fs::read_link(format!("/proc/self/fd/{}", file.as_raw_fd())).ok()
}

#[cfg(target_os = "windows")]
fn path_of_open_file(file: &File) -> Option<std::path::PathBuf> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        GetFinalPathNameByHandleW, FILE_NAME_NORMALIZED,
    };

    let handle = file.as_raw_handle() as windows_sys::Win32::Foundation::HANDLE;
    // Safety: a null buffer with zero length asks only for the required size.
    let needed =
        unsafe { GetFinalPathNameByHandleW(handle, std::ptr::null_mut(), 0, FILE_NAME_NORMALIZED) };
    if needed == 0 {
        return None;
    }
    let mut buffer = vec![0_u16; needed as usize];
    // Safety: the buffer is exactly the length the call just asked for.
    let written = unsafe {
        GetFinalPathNameByHandleW(
            handle,
            buffer.as_mut_ptr(),
            buffer.len() as u32,
            FILE_NAME_NORMALIZED,
        )
    };
    if written == 0 || written as usize > buffer.len() {
        return None;
    }
    let text = String::from_utf16(&buffer[..written as usize]).ok()?;
    // The normalized form carries the `\\?\` extended-length prefix, which no
    // registered root is written with.
    Some(std::path::PathBuf::from(
        text.strip_prefix(r"\\?\").unwrap_or(&text),
    ))
}

/// How many documents may be open for reading at once.
///
/// Each costs one descriptor. This is far beyond the number of document tabs a
/// person keeps open and far below any platform descriptor limit, so the bound
/// never binds in practice while still being a bound.
///
/// Reaching it refuses the new document. It never closes an existing one: every
/// live capability belongs to a tab that is still on screen, and silently
/// revoking one would break a document the person is reading in order to open a
/// different one.
const MAX_OPEN_CAPABILITIES: usize = 128;

/// The largest file served directly to the viewer.
///
/// Ranges mean memory does not scale with file size, so a PDF or an image is
/// cheap to display regardless of how big the file is. This bound exists only to
/// refuse the pathological case.
const MAX_DOCUMENT_BYTES: u64 = 512 * 1024 * 1024;

/// What the webview learns about a document it is allowed to read.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentSource {
    /// The bearer token for `exec-doc://`. Unguessable, and meaningless once released.
    pub capability_id: String,
    pub name: String,
    pub size: u64,
    pub format: DocumentFormat,
    pub viewer_kind: ViewerKind,
    /// The largest size this file's viewer will accept.
    ///
    /// Returned rather than duplicated in the interface, so the number a person
    /// is told is provably the number that was enforced. A limit written down in
    /// two places is a limit that will eventually be wrong in one of them.
    pub size_limit: u64,
}

/// What the file looked like when the capability was minted.
///
/// Compared against a fresh `fstat` of the same descriptor on every read. A
/// difference means someone rewrote the inode underneath us, which no reader can
/// prevent but every reader can notice.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Identity {
    size: u64,
    /// Nanoseconds since the epoch, or `None` when the platform withholds it.
    modified_at: Option<u128>,
}

impl Identity {
    fn of(file: &File) -> Option<Self> {
        let metadata = file.metadata().ok()?;
        Some(Self {
            size: metadata.len(),
            modified_at: metadata
                .modified()
                .ok()
                .and_then(|value| value.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|value| value.as_nanos()),
        })
    }
}

/// The inode, size and modification time (nanoseconds) the daemon checked on its own descriptor.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Admitted {
    pub device: u64,
    pub inode: u64,
    pub size: u64,
    pub modified_ns: u128,
}

impl Admitted {
    fn matches(&self, metadata: &std::fs::Metadata) -> bool {
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            let modified = u128::try_from(metadata.mtime())
                .ok()
                .zip(u128::try_from(metadata.mtime_nsec()).ok())
                .map(|(seconds, nanos)| seconds * 1_000_000_000 + nanos);
            metadata.dev() == self.device
                && metadata.ino() == self.inode
                && metadata.len() == self.size
                && modified == Some(self.modified_ns)
        }
        #[cfg(not(unix))]
        {
            let _ = metadata;
            false
        }
    }
}

/// The outcome of a read against a capability.
///
/// Three outcomes rather than an `Option`, because "you may not read this" and
/// "this is no longer the document you opened" need different messages. Folding
/// them together would show a permission failure for an ordinary file save.
pub enum ReadOutcome {
    Bytes(Vec<u8>),
    /// Unknown, released, or never minted.
    Denied,
    /// The file was rewritten in place since it was opened.
    Changed,
}

/// One document, pinned open.
struct Capability {
    /// The descriptor every read is served from. This field is the boundary.
    ///
    /// Shared so a read can take a handle, release the registry lock, and then
    /// block on storage without stalling every other open document.
    file: Arc<File>,
    size: u64,
    /// Recorded at mint, rechecked before and after every read.
    identity: Identity,
}

#[derive(Default)]
pub struct DocumentRegistry {
    open: Mutex<HashMap<String, Capability>>,
}

impl DocumentRegistry {
    pub fn new() -> Arc<Self> {
        Arc::new(Self::default())
    }

    /// Opens one authorized generated file without granting its parent directory.
    pub fn mint_exact(&self, path: &Path) -> Result<DocumentSource, ServiceError> {
        self.mint_checked(path, &[], true, None)
    }

    /// Exact grant for a file the daemon already admitted: the opened descriptor must be the same
    /// inode, with the same size and modification time, that the daemon checked. A different file
    /// at the same path is refused. This is inode, size and time identity, not a content hash.
    pub fn mint_admitted(
        &self,
        path: &Path,
        admitted: &Admitted,
    ) -> Result<DocumentSource, ServiceError> {
        self.mint_checked(path, &[], true, Some(admitted))
    }

    /// Opens a document and returns a capability for it.
    ///
    /// The caller has already checked the path against the registered
    /// repository roots. This function re-checks the things that can only be
    /// known from the opened handle, so a path that passed the allowlist and
    /// then changed underneath cannot slip through.
    pub fn mint(&self, path: &Path, roots: &[String]) -> Result<DocumentSource, ServiceError> {
        self.mint_checked(path, roots, false, None)
    }

    fn mint_checked(
        &self,
        path: &Path,
        roots: &[String],
        exact: bool,
        admitted: Option<&Admitted>,
    ) -> Result<DocumentSource, ServiceError> {
        let mut file = open_nonblocking(path).ok_or_else(unavailable)?;

        // Re-validate the descriptor, not the path.
        //
        // The caller already checked that `path` is inside the workspace, but
        // that check and this open are two separate operations. Confirming what
        // the kernel says this handle points at closes the gap, because the
        // answer cannot be changed by anything that happens afterwards.
        //
        // A platform that will not name the descriptor is refused rather than
        // trusted, so an unknown answer can never become an allowed one.
        let opened = path_of_open_file(&file).ok_or_else(unavailable)?;
        if exact {
            // The daemon supplied a canonical file name. Resolving it again would
            // let a replacement symlink redefine the authority we were granted.
            if opened != path {
                return Err(unavailable());
            }
        } else {
            ensure_registered_path(&opened, roots).map_err(|_| unavailable())?;
        }

        let metadata = file.metadata().map_err(|_| unavailable())?;

        if let Some(admitted) = admitted {
            if !admitted.matches(&metadata) {
                return Err(unavailable());
            }
        }

        // A directory, socket, device or fifo is not a document. Reading one can
        // block forever or return an endless stream, so refuse before any read.
        if !metadata.is_file() {
            return Err(ServiceError::new(
                "not_a_file",
                "That item is not a file that can be opened.",
                false,
            ));
        }
        if metadata.len() > MAX_DOCUMENT_BYTES {
            return Err(ServiceError::new(
                "too_large",
                "This file is too large to open here.",
                false,
            ));
        }

        // Classified from the handle, so the bytes classified are provably the
        // bytes that will be served.
        let format =
            classify_handle(&mut file, extension_of(path).as_deref()).map_err(|_| unavailable())?;

        let viewer_kind = format.viewer_kind();
        let capability_id = new_capability_id();
        let source = DocumentSource {
            capability_id: capability_id.clone(),
            name: path
                .file_name()
                .and_then(|value| value.to_str())
                .unwrap_or("Document")
                .to_string(),
            size: metadata.len(),
            viewer_kind,
            size_limit: MAX_DOCUMENT_BYTES,
            format,
        };

        let identity = Identity::of(&file).ok_or_else(unavailable)?;
        let mut open = self.open.lock().map_err(|_| ServiceError::internal())?;
        // Refuse rather than evict. See the note on `MAX_OPEN_CAPABILITIES`.
        if open.len() >= MAX_OPEN_CAPABILITIES {
            return Err(ServiceError::new(
                "unavailable",
                "Too many documents are open. Close one and try again.",
                true,
            ));
        }
        open.insert(
            capability_id,
            Capability {
                file: Arc::new(file),
                size: metadata.len(),
                identity,
            },
        );
        Ok(source)
    }

    /// Reads a byte range from a capability.
    ///
    /// There is deliberately no way to reach a file from this function other
    /// than through a live capability, and no way to read bytes that belong to a
    /// different version of the document than the one that was opened.
    pub fn read_range(&self, capability_id: &str, offset: u64, length: usize) -> ReadOutcome {
        // The lock is held only long enough to take a handle. Reading a range can
        // block for as long as the underlying storage takes, and holding the
        // registry lock across that would serialise every open document behind
        // the slowest one: a file on a sleeping external disk would stall an
        // unrelated PDF in another pane.
        let (file, size, expected) = {
            let Ok(open) = self.open.lock() else {
                return ReadOutcome::Denied;
            };
            let Some(capability) = open.get(capability_id) else {
                return ReadOutcome::Denied;
            };
            (
                Arc::clone(&capability.file),
                capability.size,
                capability.identity,
            )
        };

        // Checked before the read rather than once at open, because a document is
        // read across many requests over a long time and a rewrite can land
        // between any two of them.
        match Identity::of(&file) {
            Some(current) if current == expected => {}
            Some(_) => return ReadOutcome::Changed,
            None => return ReadOutcome::Denied,
        }

        if offset >= size {
            return ReadOutcome::Bytes(Vec::new());
        }
        let available = size - offset;
        let wanted = (length as u64).min(available) as usize;
        let mut buffer = vec![0_u8; wanted];
        if read_exact_at(&file, &mut buffer, offset).is_err() {
            return ReadOutcome::Denied;
        }

        // Checked again afterwards. The read is not atomic with respect to a
        // writer, so a rewrite that began after the first check could have landed
        // while these bytes were being copied. Rechecking turns that into an
        // honest "this file changed" instead of a response that silently splices
        // two versions of the document together.
        //
        // This narrows the window rather than abolishing it: only a snapshot
        // taken before the first read could do that, and copying every document
        // to read it is a worse trade. What it does guarantee is that any rewrite
        // which changes size or modification time and completes before the
        // response is built will be caught.
        match Identity::of(&file) {
            Some(current) if current == expected => ReadOutcome::Bytes(buffer),
            Some(_) => ReadOutcome::Changed,
            None => ReadOutcome::Denied,
        }
    }

    pub fn size_of(&self, capability_id: &str) -> Option<u64> {
        let open = self.open.lock().ok()?;
        open.get(capability_id).map(|entry| entry.size)
    }

    /// Closes a document. Idempotent, because a pane may release during
    /// teardown after the tab has already been dropped.
    pub fn release(&self, capability_id: &str) {
        if let Ok(mut open) = self.open.lock() {
            open.remove(capability_id);
        }
    }

    #[cfg(test)]
    fn len(&self) -> usize {
        self.open.lock().expect("registry lock").len()
    }
}

fn unavailable() -> ServiceError {
    ServiceError::new("io_failed", "This file is unavailable.", true)
}

/// 256 bits from the system generator. Capability ids are bearer tokens, so they
/// must not be sequential, timestamped, or derived from the path.
fn new_capability_id() -> String {
    let mut id = String::with_capacity(64);
    for _ in 0..2 {
        id.push_str(&uuid::Uuid::new_v4().simple().to_string());
    }
    id
}

/// Positional read that does not disturb the descriptor's own file position.
///
/// Range requests arrive concurrently. A `seek` followed by a `read` is two
/// operations on shared mutable state, so two overlapping requests would
/// interleave and each would receive the other's bytes. The positional syscall
/// is atomic with respect to its offset and has no such race.
#[cfg(unix)]
fn read_exact_at(file: &File, buffer: &mut [u8], offset: u64) -> std::io::Result<()> {
    use std::os::unix::fs::FileExt;
    file.read_exact_at(buffer, offset)
}

#[cfg(windows)]
fn read_exact_at(file: &File, buffer: &mut [u8], offset: u64) -> std::io::Result<()> {
    use std::os::windows::fs::FileExt;
    let mut filled = 0;
    while filled < buffer.len() {
        match file.seek_read(&mut buffer[filled..], offset + filled as u64) {
            Ok(0) => {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::UnexpectedEof,
                    "short read",
                ))
            }
            Ok(count) => filled += count,
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(error),
        }
    }
    Ok(())
}

#[cfg(test)]
#[path = "capability_exact_tests.rs"]
mod exact_tests;

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use std::path::PathBuf;

    fn temp_file(name: &str, bytes: &[u8]) -> PathBuf {
        let path =
            std::env::temp_dir().join(format!("exec-doc-test-{}-{name}", std::process::id()));
        let mut file = File::create(&path).expect("create");
        file.write_all(bytes).expect("write");
        path
    }

    fn bytes(outcome: ReadOutcome) -> Vec<u8> {
        match outcome {
            ReadOutcome::Bytes(value) => value,
            ReadOutcome::Denied => panic!("expected bytes, was denied"),
            ReadOutcome::Changed => panic!("expected bytes, was reported changed"),
        }
    }

    /// The rename form of replacement, which is how most editors save. The old
    /// inode stays reachable through the descriptor, so reads stay coherent and
    /// the person keeps reading the document they opened.
    /// The workspace the fixtures live in, as the registry would be told it.
    fn roots() -> Vec<String> {
        vec![std::env::temp_dir().to_string_lossy().to_string()]
    }

    #[test]
    fn an_atomically_replaced_file_keeps_serving_its_own_bytes() {
        let path = temp_file("swap.pdf", b"%PDF-1.7 ORIGINAL CONTENT");
        let registry = DocumentRegistry::new();
        let source = registry.mint(&path, &roots()).expect("mint");
        let head = bytes(registry.read_range(&source.capability_id, 0, 8));

        let replacement = temp_file("swap-new.pdf", b"%PDF-1.7 REPLACED!!!!!!!!");
        std::fs::rename(&replacement, &path).expect("atomic replace");

        assert_eq!(&head, b"%PDF-1.7");
        assert_eq!(
            &bytes(registry.read_range(&source.capability_id, 9, 8)),
            b"ORIGINAL",
            "a renamed-over file must not change what an open document serves"
        );
        std::fs::remove_file(&path).ok();
    }

    /// The truncate form, which no reader can prevent. It must be detected and
    /// reported rather than served as a document stitched from two versions.
    #[test]
    fn a_file_rewritten_in_place_is_reported_as_changed() {
        let path = temp_file("rewrite.pdf", b"%PDF-1.7 ORIGINAL CONTENT");
        let registry = DocumentRegistry::new();
        let source = registry.mint(&path, &roots()).expect("mint");
        assert_eq!(
            &bytes(registry.read_range(&source.capability_id, 0, 8)),
            b"%PDF-1.7"
        );

        // Same inode, overwritten in place, and long enough after the mint that
        // the recorded timestamp genuinely differs.
        std::thread::sleep(std::time::Duration::from_millis(20));
        std::fs::write(&path, b"%PDF-1.7 SOMETHING ELSE ENTIRELY").expect("rewrite");

        assert!(
            matches!(
                registry.read_range(&source.capability_id, 9, 8),
                ReadOutcome::Changed
            ),
            "an in-place rewrite must be detected, never served"
        );
        std::fs::remove_file(&path).ok();
    }

    #[test]
    fn a_released_capability_serves_nothing() {
        let path = temp_file("release.pdf", b"%PDF-1.7 body");
        let registry = DocumentRegistry::new();
        let source = registry.mint(&path, &roots()).expect("mint");

        assert!(matches!(
            registry.read_range(&source.capability_id, 0, 4),
            ReadOutcome::Bytes(_)
        ));
        registry.release(&source.capability_id);
        assert!(matches!(
            registry.read_range(&source.capability_id, 0, 4),
            ReadOutcome::Denied
        ));
        // Releasing twice is a no-op, because teardown can arrive after drop.
        registry.release(&source.capability_id);
        assert!(matches!(
            registry.read_range("never-minted", 0, 4),
            ReadOutcome::Denied
        ));
        std::fs::remove_file(&path).ok();
    }

    /// The bound refuses the newcomer instead of revoking a document someone is
    /// reading. Evicting the least recently read capability would close the tab
    /// that had been quietly open the longest, which is the one most likely to be
    /// a long document someone is part way through.
    #[test]
    fn the_bound_refuses_new_documents_and_never_revokes_open_ones() {
        let registry = DocumentRegistry::new();
        let mut paths = Vec::new();
        let mut first_capability = None;
        for index in 0..MAX_OPEN_CAPABILITIES {
            let path = temp_file(&format!("bound-{index}.pdf"), b"%PDF-1.7");
            let source = registry.mint(&path, &roots()).expect("mint");
            if index == 0 {
                first_capability = Some(source.capability_id);
            }
            paths.push(path);
        }
        assert_eq!(registry.len(), MAX_OPEN_CAPABILITIES);

        let extra = temp_file("bound-extra.pdf", b"%PDF-1.7");
        assert!(
            registry.mint(&extra, &roots()).is_err(),
            "the bound must refuse rather than evict"
        );
        assert_eq!(registry.len(), MAX_OPEN_CAPABILITIES);

        // The oldest capability is still readable, which is the property that
        // eviction destroyed.
        let first = first_capability.expect("first capability");
        assert!(matches!(
            registry.read_range(&first, 0, 4),
            ReadOutcome::Bytes(_)
        ));

        // Releasing one makes room again, so the bound is a queue and not a wall.
        registry.release(&first);
        assert!(registry.mint(&extra, &roots()).is_ok());

        std::fs::remove_file(&extra).ok();
        for path in paths {
            std::fs::remove_file(path).ok();
        }
    }

    /// A directory can never be read as a document.
    #[test]
    fn a_directory_is_not_a_document() {
        let registry = DocumentRegistry::new();
        assert!(registry.mint(&std::env::temp_dir(), &roots()).is_err());
    }

    /// A file outside the workspace is refused even when the path handed to the
    /// registry looks acceptable, because the descriptor is what gets checked.
    #[test]
    fn a_file_outside_the_workspace_is_refused() {
        let registry = DocumentRegistry::new();
        let path = temp_file("outside.pdf", b"%PDF-1.7");
        let elsewhere = vec![std::env::temp_dir()
            .join("exec-not-a-root")
            .to_string_lossy()
            .to_string()];
        assert!(registry.mint(&path, &elsewhere).is_err());
        std::fs::remove_file(&path).ok();
    }

    #[test]
    fn reads_are_clamped_to_the_file() {
        let path = temp_file("clamp.pdf", b"%PDF-1.7");
        let registry = DocumentRegistry::new();
        let source = registry.mint(&path, &roots()).expect("mint");
        // Past the end returns what exists rather than failing or exposing
        // uninitialised memory.
        assert_eq!(
            &bytes(registry.read_range(&source.capability_id, 4, 4096)),
            b"-1.7"
        );
        assert!(bytes(registry.read_range(&source.capability_id, 9999, 16)).is_empty());
        std::fs::remove_file(&path).ok();
    }
}
