use std::ffi::OsString;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use tauri::AppHandle;
use tauri_plugin_dialog::DialogExt;

use crate::auth::AuthService;
use crate::reliability::ServiceError;
use crate::store::{Store, ThreadKind};

const FINITE_FS_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(30);
const MARKDOWN_EXTENSION: &str = "md";

fn fs_error(message: impl Into<String>) -> ServiceError {
    ServiceError::new("io_failed", message, true)
}

fn current_user(auth: &AuthService) -> Result<String, ServiceError> {
    auth.current_user_id().ok_or_else(|| {
        ServiceError::new(
            "authentication_required",
            "Sign in to access repository files.",
            false,
        )
    })
}

/// Runs filesystem work off the UI thread under one shared finite budget.
///
/// Visible to the crate so the document module reuses this timeout policy
/// rather than growing a second one that could drift from it.
pub(crate) async fn run_finite_fs<T, F>(work: F) -> Result<T, ServiceError>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, ServiceError> + Send + 'static,
{
    let task = tauri::async_runtime::spawn_blocking(work);
    tokio::time::timeout(FINITE_FS_TIMEOUT, task)
        .await
        .map_err(|_| {
            ServiceError::new(
                "timed_out",
                "The filesystem did not respond in time. Check that the drive is connected and try again.",
                true,
            )
        })?
        .map_err(|_| ServiceError::internal())?
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum FileEntryKind {
    Folder,
    File,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileEntry {
    pub name: String,
    pub path: String,
    pub kind: FileEntryKind,
}

/// Opens the operating system's folder chooser. Picking does not grant broad
/// webview filesystem access: the selected path must still be registered as a
/// repository before `read_dir` accepts it.
#[tauri::command]
pub async fn pick_folder(
    app: AppHandle,
    title: Option<String>,
) -> Result<Option<String>, ServiceError> {
    let mut dialog = app.dialog().file();
    if let Some(title) = title.filter(|value| !value.trim().is_empty()) {
        dialog = dialog.set_title(title);
    }

    // Native dialogs run on the main event loop. The blocking API can prevent
    // that loop from delivering the selection callback, leaving the webview's
    // invoke pending forever. Bridge the non-blocking callback into this async
    // command instead, so selecting or cancelling always settles the promise.
    let (sender, receiver) = tokio::sync::oneshot::channel();
    dialog.pick_folder(move |path| {
        let result = path
            .map(|path| {
                path.into_path()
                    .map(|value| value.to_string_lossy().into_owned())
                    .map_err(|_| fs_error("The selected folder is unavailable."))
            })
            .transpose();
        let _ = sender.send(result);
    });

    receiver.await.map_err(|_| {
        ServiceError::new(
            "unavailable",
            "The folder picker closed unexpectedly.",
            true,
        )
    })?
}

/// Reads exactly one directory level. For example, requesting `<worktree>/src`
/// returns `src/main.ts` and `src/components`, but never walks their children.
#[tauri::command]
pub async fn read_dir(
    path: String,
    store: tauri::State<'_, Arc<Store>>,
    auth: tauri::State<'_, Arc<AuthService>>,
) -> Result<Vec<FileEntry>, ServiceError> {
    let user_id = current_user(&auth)?;
    let store = store.inner().clone();
    run_finite_fs(move || {
        let roots = store
            .registered_roots(&user_id)
            .map_err(|_| ServiceError::internal())?;
        read_registered_directory(Path::new(&path), &roots)
            .map_err(|_| fs_error("The repository folder could not be read."))
    })
    .await
}

pub(crate) fn ensure_registered_path(path: &Path, roots: &[String]) -> Result<PathBuf, String> {
    let canonical_path = path
        .canonicalize()
        .map_err(|_| "workspace path is unavailable".to_string())?;
    // Canonicalizing both sides prevents `worktree/link -> /private` from
    // escaping the allowlist. A normal lexical `starts_with` check would not.
    let allowed = roots.iter().any(|root| {
        Path::new(root)
            .canonicalize()
            .is_ok_and(|canonical_root| canonical_path.starts_with(canonical_root))
    });
    if allowed {
        Ok(canonical_path)
    } else {
        Err("path is outside the registered workspace".into())
    }
}

fn read_registered_directory(path: &Path, roots: &[String]) -> Result<Vec<FileEntry>, String> {
    let canonical_path = ensure_registered_path(path, roots)?;
    if !canonical_path.is_dir() {
        return Err("path is not a folder".into());
    }

    let mut entries = Vec::new();
    for result in std::fs::read_dir(&canonical_path).map_err(|error| error.to_string())? {
        let entry = result.map_err(|error| error.to_string())?;
        let name = entry.file_name().to_string_lossy().into_owned();
        // `.git` is implementation state rather than repository content and can
        // contain large object trees. Other dotfiles remain visible.
        if name == ".git" {
            continue;
        }
        let entry_path = entry.path();
        let resolved = entry_path
            .canonicalize()
            .map_err(|error| error.to_string())?;
        if !resolved.starts_with(&canonical_path) {
            continue;
        }
        let metadata = resolved.metadata().map_err(|error| error.to_string())?;
        let kind = if metadata.is_dir() {
            FileEntryKind::Folder
        } else if metadata.is_file() {
            FileEntryKind::File
        } else {
            continue;
        };
        entries.push(FileEntry {
            name,
            path: entry_path.to_string_lossy().into_owned(),
            kind,
        });
    }
    entries.sort_by(|left, right| {
        kind_rank(left.kind)
            .cmp(&kind_rank(right.kind))
            .then_with(|| left.name.to_lowercase().cmp(&right.name.to_lowercase()))
    });
    Ok(entries)
}

fn kind_rank(kind: FileEntryKind) -> u8 {
    match kind {
        FileEntryKind::Folder => 0,
        FileEntryKind::File => 1,
    }
}

fn workspace_worktree(
    store: &Arc<Store>,
    user_id: &str,
    thread_id: &str,
) -> Result<PathBuf, ServiceError> {
    let thread = store
        .thread(user_id, thread_id)
        .map_err(|_| ServiceError::internal())?
        .ok_or_else(|| {
            ServiceError::new(
                "workspace_unavailable",
                "The active workspace is unavailable.",
                true,
            )
        })?;
    if thread.kind != ThreadKind::Repository {
        return Err(ServiceError::new(
            "workspace_unavailable",
            "Open a repository workspace before managing files.",
            false,
        ));
    }
    let roots = store
        .registered_roots(user_id)
        .map_err(|_| ServiceError::internal())?;
    ensure_registered_path(Path::new(&thread.worktree_path), &roots)
        .map_err(|_| fs_error("The active workspace folder is unavailable."))
}

fn workspace_path_has_git_metadata(path: &Path, worktree: &Path) -> bool {
    path.strip_prefix(worktree)
        .ok()
        .is_some_and(|relative| relative.components().any(|part| part.as_os_str() == ".git"))
}

fn workspace_entry_path(worktree: &Path, requested: &Path) -> Result<PathBuf, ServiceError> {
    if requested
        .symlink_metadata()
        .map_err(|_| fs_error("The file is no longer available."))?
        .file_type()
        .is_symlink()
    {
        return Err(ServiceError::new(
            "invalid_file",
            "Choose a file or folder from the workspace.",
            false,
        ));
    }
    let path = requested
        .canonicalize()
        .map_err(|_| fs_error("The file is no longer available."))?;
    if path == worktree
        || !path.starts_with(worktree)
        || workspace_path_has_git_metadata(&path, worktree)
    {
        return Err(ServiceError::new(
            "invalid_path",
            "Choose a file inside the active workspace.",
            false,
        ));
    }
    let metadata = path
        .symlink_metadata()
        .map_err(|_| fs_error("The file is no longer available."))?;
    if !metadata.is_file() && !metadata.is_dir() {
        return Err(ServiceError::new(
            "invalid_file",
            "Choose a file or folder from the workspace.",
            false,
        ));
    }
    Ok(path)
}

fn workspace_directory_path(worktree: &Path, requested: &Path) -> Result<PathBuf, ServiceError> {
    if requested
        .symlink_metadata()
        .map_err(|_| fs_error("The folder is no longer available."))?
        .file_type()
        .is_symlink()
    {
        return Err(ServiceError::new(
            "invalid_path",
            "Choose a folder inside the active workspace.",
            false,
        ));
    }
    let path = requested
        .canonicalize()
        .map_err(|_| fs_error("The folder is no longer available."))?;
    if !path.starts_with(worktree)
        || workspace_path_has_git_metadata(&path, worktree)
        || !path.is_dir()
    {
        return Err(ServiceError::new(
            "invalid_path",
            "Choose a folder inside the active workspace.",
            false,
        ));
    }
    Ok(path)
}

fn workspace_entry_name(name: &str) -> Result<&str, ServiceError> {
    let requested = name.trim();
    if requested.is_empty()
        || requested != name
        || requested.len() > 255
        || requested == "."
        || requested == ".."
        || requested.eq_ignore_ascii_case(".git")
        || requested.ends_with('.')
        || requested.chars().any(|character| {
            character.is_control()
                || matches!(
                    character,
                    '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|'
                )
        })
        || has_windows_reserved_stem(requested)
    {
        return Err(ServiceError::new(
            "invalid_name",
            "Use a short name without folder characters.",
            false,
        ));
    }
    Ok(requested)
}

fn workspace_file_entry(path: &Path) -> Result<FileEntry, ServiceError> {
    let metadata = path
        .symlink_metadata()
        .map_err(|_| fs_error("The file is no longer available."))?;
    let kind = if metadata.is_dir() {
        FileEntryKind::Folder
    } else if metadata.is_file() {
        FileEntryKind::File
    } else {
        return Err(ServiceError::new(
            "invalid_file",
            "Choose a file or folder from the workspace.",
            false,
        ));
    };
    let name = path
        .file_name()
        .and_then(|value| value.to_str())
        .ok_or_else(|| fs_error("The file name is unavailable."))?;
    Ok(FileEntry {
        name: name.to_owned(),
        path: path.to_string_lossy().into_owned(),
        kind,
    })
}

fn create_workspace_entry_in_directory(
    parent: &Path,
    name: &str,
    kind: FileEntryKind,
) -> Result<FileEntry, ServiceError> {
    let destination = parent.join(workspace_entry_name(name)?);
    let created = match kind {
        FileEntryKind::File => std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&destination)
            .and_then(|file| file.sync_all()),
        FileEntryKind::Folder => std::fs::create_dir(&destination),
    };
    match created {
        Ok(()) => {
            sync_parent_directory(parent);
            workspace_file_entry(&destination)
        }
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => Err(ServiceError::new(
            "name_taken",
            "An item with that name already exists in this folder.",
            false,
        )),
        Err(_) => Err(fs_error("The item could not be created.")),
    }
}

#[cfg(target_os = "macos")]
fn rename_workspace_entry_without_replacing(
    source: &Path,
    destination: &Path,
) -> Result<(), ServiceError> {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;

    let source = CString::new(source.as_os_str().as_bytes())
        .map_err(|_| fs_error("The item could not be renamed."))?;
    let destination = CString::new(destination.as_os_str().as_bytes())
        .map_err(|_| fs_error("The item could not be renamed."))?;
    // `RENAME_EXCL` gives rename the only behaviour this UI can safely promise:
    // a destination created by somebody else is never overwritten.
    let result =
        unsafe { libc::renamex_np(source.as_ptr(), destination.as_ptr(), libc::RENAME_EXCL) };
    if result == 0 {
        Ok(())
    } else if std::io::Error::last_os_error().kind() == std::io::ErrorKind::AlreadyExists {
        Err(ServiceError::new(
            "name_taken",
            "An item with that name already exists in this folder.",
            false,
        ))
    } else {
        Err(fs_error("The item could not be renamed."))
    }
}

#[cfg(not(target_os = "macos"))]
fn rename_workspace_entry_without_replacing(
    _source: &Path,
    _destination: &Path,
) -> Result<(), ServiceError> {
    Err(ServiceError::new(
        "unavailable",
        "Renaming files is not available on this device.",
        false,
    ))
}

fn rename_workspace_entry_in_place(source: &Path, name: &str) -> Result<FileEntry, ServiceError> {
    let destination = source
        .parent()
        .ok_or_else(|| fs_error("The item has no parent folder."))?
        .join(workspace_entry_name(name)?);
    if destination == source {
        return workspace_file_entry(source);
    }
    rename_workspace_entry_without_replacing(source, &destination)?;
    sync_parent_directory(source.parent().expect("checked above"));
    workspace_file_entry(&destination)
}

const EDITABLE_LIMIT: u64 = 25 * 1024 * 1024;
const LARGE_FILE_LIMIT: u64 = 100 * 1024 * 1024;
const SNIFF_BYTES: usize = 64 * 1024;
const MAX_CHUNK_BYTES: usize = 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ContentKind {
    Text,
    Binary,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum FileMode {
    Editable,
    LargeReadonly,
    MetadataOnly,
    Binary,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileMetadata {
    pub path: String,
    pub name: String,
    pub size: u64,
    pub modified_at: u64,
    pub language: String,
    pub content_kind: ContentKind,
    pub mode: FileMode,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileChunk {
    pub offset: u64,
    pub next_offset: u64,
    pub content: String,
    pub eof: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileSearchMatch {
    pub offset: u64,
    pub preview: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileSearchPage {
    pub matches: Vec<FileSearchMatch>,
    pub next_cursor: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileContents {
    pub content: String,
    pub language: String,
    pub read_only: bool,
}

fn inspect_file(path: &Path) -> Result<FileMetadata, ServiceError> {
    let metadata = path
        .metadata()
        .map_err(|_| fs_error("The repository file is unavailable."))?;
    if !metadata.is_file() {
        return Err(fs_error("The requested path is not a file."));
    }
    let mut file = std::fs::File::open(path)
        .map_err(|_| fs_error("The repository file could not be opened."))?;
    let mut prefix = vec![0_u8; SNIFF_BYTES.min(metadata.len() as usize)];
    let read = file
        .read(&mut prefix)
        .map_err(|_| fs_error("The repository file could not be inspected."))?;
    prefix.truncate(read);
    let invalid_utf8 = std::str::from_utf8(&prefix)
        .err()
        .is_some_and(|error| error.error_len().is_some());
    let binary = prefix.contains(&0)
        || invalid_utf8
        || (!prefix.is_empty()
            && prefix
                .iter()
                .filter(|byte| byte.is_ascii_control() && !matches!(byte, b'\n' | b'\r' | b'\t'))
                .count()
                * 10
                > prefix.len());
    let content_kind = if binary {
        ContentKind::Binary
    } else {
        ContentKind::Text
    };
    let mode = if binary {
        FileMode::Binary
    } else if metadata.len() <= EDITABLE_LIMIT {
        FileMode::Editable
    } else if metadata.len() <= LARGE_FILE_LIMIT {
        FileMode::LargeReadonly
    } else {
        FileMode::MetadataOnly
    };
    let modified_at = metadata
        .modified()
        .ok()
        .and_then(|value| value.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|value| value.as_millis().min(u128::from(u64::MAX)) as u64)
        .unwrap_or(0);
    Ok(FileMetadata {
        path: path.to_string_lossy().into_owned(),
        name: path
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("File")
            .to_string(),
        size: metadata.len(),
        modified_at,
        language: language_for_path(path).into(),
        content_kind,
        mode,
    })
}

async fn registered_file_path(
    path: String,
    store: Arc<Store>,
    user_id: String,
) -> Result<PathBuf, ServiceError> {
    run_finite_fs(move || {
        let roots = store
            .registered_roots(&user_id)
            .map_err(|_| ServiceError::internal())?;
        ensure_registered_path(Path::new(&path), &roots)
            .map_err(|_| fs_error("The repository file is unavailable."))
    })
    .await
}

#[tauri::command]
pub async fn get_file_metadata(
    path: String,
    store: tauri::State<'_, Arc<Store>>,
    auth: tauri::State<'_, Arc<AuthService>>,
) -> Result<FileMetadata, ServiceError> {
    let user_id = current_user(&auth)?;
    let store = store.inner().clone();
    run_finite_fs(move || {
        let roots = store
            .registered_roots(&user_id)
            .map_err(|_| ServiceError::internal())?;
        let canonical = ensure_registered_path(Path::new(&path), &roots)
            .map_err(|_| fs_error("The repository file is unavailable."))?;
        inspect_file(&canonical)
    })
    .await
}

#[tauri::command]
pub async fn read_file(
    path: String,
    store: tauri::State<'_, Arc<Store>>,
    auth: tauri::State<'_, Arc<AuthService>>,
) -> Result<FileContents, ServiceError> {
    let user_id = current_user(&auth)?;
    let store = store.inner().clone();
    run_finite_fs(move || {
        let roots = store
            .registered_roots(&user_id)
            .map_err(|_| ServiceError::internal())?;
        let canonical = ensure_registered_path(Path::new(&path), &roots)
            .map_err(|_| fs_error("The repository file is unavailable."))?;
        let metadata = inspect_file(&canonical)?;
        if metadata.mode != FileMode::Editable {
            return Err(ServiceError::new(
                if metadata.mode == FileMode::Binary {
                    "unsupported_file"
                } else {
                    "file_too_large"
                },
                if metadata.mode == FileMode::Binary {
                    "This is a binary file."
                } else {
                    "This file requires the large-file viewer."
                },
                false,
            ));
        }
        let bytes = std::fs::read(&canonical)
            .map_err(|_| fs_error("The repository file could not be read."))?;
        let content = String::from_utf8(bytes)
            .map_err(|_| ServiceError::new("unsupported_file", "This is a binary file.", false))?;
        Ok(FileContents {
            content,
            language: language_for_path(&canonical).into(),
            read_only: false,
        })
    })
    .await
}

/// Write a new Markdown document at the root of one active workspace.
///
/// Called when a person saves a new document, not when they open one: a menu
/// click used to leave an empty file behind whether or not anything was ever
/// written in it. The thread id, rather than a renderer-provided path,
/// establishes the directory so the command cannot be used to write elsewhere,
/// and an existing name is refused rather than replaced.
#[tauri::command(rename_all = "snake_case")]
pub async fn create_markdown_file(
    thread_id: String,
    title: String,
    content: String,
    store: tauri::State<'_, Arc<Store>>,
    auth: tauri::State<'_, Arc<AuthService>>,
) -> Result<FileMetadata, ServiceError> {
    if content.len() > EDITABLE_LIMIT as usize {
        return Err(ServiceError::new(
            "file_too_large",
            "This document is too large to save here.",
            false,
        ));
    }
    let user_id = current_user(&auth)?;
    let store = store.inner().clone();
    run_finite_fs(move || {
        let worktree = markdown_worktree(&store, &user_id, &thread_id, "creating")?;
        create_markdown_file_in_worktree(&worktree, &title, &content)
    })
    .await
}

/// Rename a Markdown file within its active worktree without allowing a
/// renderer-supplied path to escape that workspace or replace another file.
#[tauri::command(rename_all = "snake_case")]
pub async fn rename_markdown_file(
    thread_id: String,
    path: String,
    title: String,
    store: tauri::State<'_, Arc<Store>>,
    auth: tauri::State<'_, Arc<AuthService>>,
) -> Result<FileMetadata, ServiceError> {
    let user_id = current_user(&auth)?;
    let store = store.inner().clone();
    run_finite_fs(move || {
        let worktree = markdown_worktree(&store, &user_id, &thread_id, "renaming")?;
        let roots = store
            .registered_roots(&user_id)
            .map_err(|_| ServiceError::internal())?;
        let source = ensure_registered_path(Path::new(&path), &roots)
            .map_err(|_| fs_error("The Markdown file is unavailable."))?;
        if !source.starts_with(&worktree) {
            return Err(ServiceError::new(
                "invalid_path",
                "The Markdown file is outside the active workspace.",
                false,
            ));
        }
        rename_markdown_file_in_place(&source, &title)
    })
    .await
}

/// Put one Markdown document back to bytes the person already had.
///
/// This exists because an ordinary save cannot do it. `write_file` requires an
/// existing, editable, in-place file, which is exactly what an abnormal agent
/// turn may have taken away: the document can be gone, replaced by a symbolic
/// link, turned into something binary, or grown past the editor's limit. Those
/// are the cases a restore is *for*, so refusing them would leave a person
/// holding text that only exists in a locked editor.
///
/// It is narrow on purpose. The thread establishes the worktree, the parent
/// folder is resolved and checked for containment before the file name is
/// joined back on, only a Markdown name is accepted, and the write lands
/// through one atomic rename that replaces a link rather than following it.
#[tauri::command(rename_all = "snake_case")]
pub async fn restore_markdown_file(
    thread_id: String,
    path: String,
    content: String,
    store: tauri::State<'_, Arc<Store>>,
    auth: tauri::State<'_, Arc<AuthService>>,
) -> Result<FileMetadata, ServiceError> {
    let user_id = current_user(&auth)?;
    let store = store.inner().clone();
    run_finite_fs(move || {
        if content.len() as u64 > EDITABLE_LIMIT {
            return Err(ServiceError::new(
                "file_too_large",
                "This document is too large to restore in the editor.",
                false,
            ));
        }
        let worktree = markdown_worktree(&store, &user_id, &thread_id, "restoring")?;
        let requested = Path::new(&path);
        let name = requested
            .file_name()
            .filter(|_| {
                requested
                    .extension()
                    .and_then(|value| value.to_str())
                    .is_some_and(|value| value.eq_ignore_ascii_case(MARKDOWN_EXTENSION))
            })
            .ok_or_else(|| {
                ServiceError::new(
                    "invalid_file",
                    "Only Markdown files can be restored here.",
                    false,
                )
            })?;
        // The parent is resolved rather than the file, because the file itself
        // may no longer exist - and resolving the file would follow a link the
        // restore is meant to replace.
        let roots = store
            .registered_roots(&user_id)
            .map_err(|_| ServiceError::internal())?;
        let parent = requested
            .parent()
            .ok_or_else(|| fs_error("The Markdown document has no parent folder."))?;
        let parent = ensure_registered_path(parent, &roots)
            .map_err(|_| fs_error("The document's folder is unavailable."))?;
        if !parent.starts_with(&worktree) {
            return Err(ServiceError::new(
                "invalid_path",
                "The Markdown document is outside the active workspace.",
                false,
            ));
        }
        let destination = parent.join(name);
        let permissions = destination
            .symlink_metadata()
            .ok()
            .filter(|metadata| metadata.is_file())
            .map(|metadata| metadata.permissions());
        replace_file_atomically(&parent, &destination, &content, permissions)?;
        inspect_file(&destination)
    })
    .await
}

/// The active repository worktree one Markdown command may act inside.
///
/// Shared by creation, rename, and restore so all three answer "which folder"
/// the same way: from the thread, never from a renderer-supplied path.
fn markdown_worktree(
    store: &Arc<Store>,
    user_id: &str,
    thread_id: &str,
    action: &str,
) -> Result<PathBuf, ServiceError> {
    let thread = store
        .thread(user_id, thread_id)
        .map_err(|_| ServiceError::internal())?
        .ok_or_else(|| {
            ServiceError::new(
                "workspace_unavailable",
                "The active workspace is unavailable.",
                true,
            )
        })?;
    if thread.kind != ThreadKind::Repository {
        return Err(ServiceError::new(
            "workspace_unavailable",
            format!("Open a repository workspace before {action} a Markdown file."),
            false,
        ));
    }
    let roots = store
        .registered_roots(user_id)
        .map_err(|_| ServiceError::internal())?;
    ensure_registered_path(Path::new(&thread.worktree_path), &roots)
        .map_err(|_| fs_error("The active workspace folder is unavailable."))
}

#[tauri::command(rename_all = "snake_case")]
pub async fn create_workspace_entry(
    thread_id: String,
    parent_path: String,
    name: String,
    kind: FileEntryKind,
    store: tauri::State<'_, Arc<Store>>,
    auth: tauri::State<'_, Arc<AuthService>>,
) -> Result<FileEntry, ServiceError> {
    let user_id = current_user(&auth)?;
    let store = store.inner().clone();
    run_finite_fs(move || {
        let worktree = workspace_worktree(&store, &user_id, &thread_id)?;
        let parent = workspace_directory_path(&worktree, Path::new(&parent_path))?;
        create_workspace_entry_in_directory(&parent, &name, kind)
    })
    .await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn rename_workspace_entry(
    thread_id: String,
    path: String,
    name: String,
    store: tauri::State<'_, Arc<Store>>,
    auth: tauri::State<'_, Arc<AuthService>>,
) -> Result<FileEntry, ServiceError> {
    let user_id = current_user(&auth)?;
    let store = store.inner().clone();
    run_finite_fs(move || {
        let worktree = workspace_worktree(&store, &user_id, &thread_id)?;
        let source = workspace_entry_path(&worktree, Path::new(&path))?;
        rename_workspace_entry_in_place(&source, &name)
    })
    .await
}

#[cfg(target_os = "macos")]
fn copy_workspace_entry_to_clipboard(path: &Path, kind: FileEntryKind) -> Result<(), ServiceError> {
    use objc2::runtime::ProtocolObject;
    use objc2_app_kit::{NSPasteboard, NSPasteboardWriting};
    use objc2_foundation::{NSArray, NSURL};

    let url = match kind {
        FileEntryKind::Folder => NSURL::from_directory_path(path),
        FileEntryKind::File => NSURL::from_file_path(path),
    }
    .ok_or_else(|| fs_error("The item could not be copied."))?;
    let item = ProtocolObject::<dyn NSPasteboardWriting>::from_retained(url);
    let items = NSArray::from_retained_slice(&[item]);
    let pasteboard = NSPasteboard::generalPasteboard();
    pasteboard.clearContents();
    if pasteboard.writeObjects(&items) {
        Ok(())
    } else {
        Err(fs_error("The item could not be copied."))
    }
}

#[cfg(not(target_os = "macos"))]
fn copy_workspace_entry_to_clipboard(
    _path: &Path,
    _kind: FileEntryKind,
) -> Result<(), ServiceError> {
    Err(ServiceError::new(
        "unavailable",
        "Copying files is not available on this device.",
        false,
    ))
}

#[tauri::command(rename_all = "snake_case")]
pub async fn copy_workspace_entry(
    thread_id: String,
    path: String,
    store: tauri::State<'_, Arc<Store>>,
    auth: tauri::State<'_, Arc<AuthService>>,
) -> Result<(), ServiceError> {
    let user_id = current_user(&auth)?;
    let store = store.inner().clone();
    run_finite_fs(move || {
        let worktree = workspace_worktree(&store, &user_id, &thread_id)?;
        let source = workspace_entry_path(&worktree, Path::new(&path))?;
        copy_workspace_entry_to_clipboard(&source, workspace_file_entry(&source)?.kind)
    })
    .await
}

#[cfg(target_os = "macos")]
fn move_workspace_entry_to_trash(path: &Path, kind: FileEntryKind) -> Result<(), ServiceError> {
    use objc2_foundation::{NSFileManager, NSURL};

    let url = match kind {
        FileEntryKind::Folder => NSURL::from_directory_path(path),
        FileEntryKind::File => NSURL::from_file_path(path),
    }
    .ok_or_else(|| fs_error("The item could not be moved to Trash."))?;
    NSFileManager::defaultManager()
        .trashItemAtURL_resultingItemURL_error(&url, None)
        .map_err(|_| fs_error("The item could not be moved to Trash."))
}

#[cfg(not(target_os = "macos"))]
fn move_workspace_entry_to_trash(_path: &Path, _kind: FileEntryKind) -> Result<(), ServiceError> {
    Err(ServiceError::new(
        "unavailable",
        "Moving files to Trash is not available on this device.",
        false,
    ))
}

#[tauri::command(rename_all = "snake_case")]
pub async fn trash_workspace_entry(
    thread_id: String,
    path: String,
    store: tauri::State<'_, Arc<Store>>,
    auth: tauri::State<'_, Arc<AuthService>>,
) -> Result<(), ServiceError> {
    let user_id = current_user(&auth)?;
    let store = store.inner().clone();
    run_finite_fs(move || {
        let worktree = workspace_worktree(&store, &user_id, &thread_id)?;
        let source = workspace_entry_path(&worktree, Path::new(&path))?;
        let kind = workspace_file_entry(&source)?.kind;
        move_workspace_entry_to_trash(&source, kind)?;
        sync_parent_directory(
            source
                .parent()
                .expect("a workspace entry always has a parent"),
        );
        Ok(())
    })
    .await
}

/// Create `untitled.md`, then a numeric suffix only when the prior filename is
/// already present. `create_new` closes the check-and-create race without ever
/// overwriting a person's file.
fn create_markdown_file_in_worktree(
    worktree: &Path,
    title: &str,
    content: &str,
) -> Result<FileMetadata, ServiceError> {
    let name = markdown_file_name(title, MARKDOWN_EXTENSION)?;
    let path = worktree.join(name);
    // `create_new` is the whole guard: a name already in the worktree belongs to
    // a file somebody else wrote, and saving over it because a draft happened to
    // share its name would be the worst possible reading of "Save".
    let mut file = match std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)
    {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
            return Err(ServiceError::new(
                "name_taken",
                "A file with that name is already in this workspace. Choose another.",
                false,
            ));
        }
        Err(_) => return Err(fs_error("The Markdown file could not be created.")),
    };
    let written = file
        .write_all(content.as_bytes())
        .and_then(|()| file.sync_all());
    if written.is_err() {
        // A half-written new file is not a document anybody asked for, and it
        // is safe to remove precisely because nothing existed here a moment ago.
        let _ = std::fs::remove_file(&path);
        return Err(fs_error("The Markdown file could not be saved safely."));
    }
    sync_parent_directory(worktree);
    inspect_file(&path)
}

/// Rename by creating a same-filesystem hard link before removing the old
/// name. Unlike a platform rename, this never overwrites a concurrently
/// created destination. If cleanup fails both names remain, preserving data.
fn rename_markdown_file_in_place(source: &Path, title: &str) -> Result<FileMetadata, ServiceError> {
    let source_metadata = inspect_file(source)?;
    if source_metadata.mode != FileMode::Editable {
        return Err(ServiceError::new(
            "unsupported_file",
            "This Markdown file cannot be renamed in the editor.",
            false,
        ));
    }
    let extension = source
        .extension()
        .and_then(|value| value.to_str())
        .filter(|value| value.eq_ignore_ascii_case(MARKDOWN_EXTENSION))
        .ok_or_else(|| {
            ServiceError::new(
                "invalid_file",
                "Only Markdown files can be renamed here.",
                false,
            )
        })?;
    let destination_name = markdown_file_name(title, extension)?;
    let parent = source
        .parent()
        .ok_or_else(|| fs_error("The Markdown file has no parent folder."))?;
    let destination = parent.join(destination_name);
    if destination == source {
        return inspect_file(source);
    }
    create_rename_destination(source, &destination)?;
    if std::fs::remove_file(source).is_err() {
        return Err(ServiceError::new(
            "rename_incomplete",
            "The file was renamed, but its old name is still present. Remove it from Files and try again.",
            true,
        ));
    }
    sync_parent_directory(parent);
    inspect_file(&destination)
}

/// One Markdown file name rule, for creating and for renaming.
///
/// They were the same rule written once, in rename, until a new document could
/// be named before it existed. Two copies of a validation rule is two answers
/// to "is this name allowed", and the person meets whichever one they happen to
/// reach first.
fn markdown_file_name(title: &str, extension: &str) -> Result<String, ServiceError> {
    let requested = title.trim();
    if requested.is_empty()
        || title != requested
        || requested.len() > 160
        || requested.starts_with('.')
        || requested.ends_with('.')
        || requested == "."
        || requested == ".."
        || requested.chars().any(|character| {
            character.is_control()
                || matches!(
                    character,
                    '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|'
                )
        })
    {
        return Err(ServiceError::new(
            "invalid_name",
            "Use a short file name without folder characters.",
            false,
        ));
    }
    let name = if requested.to_ascii_lowercase().ends_with(".md") {
        requested.to_string()
    } else {
        format!("{requested}.{extension}")
    };
    if has_windows_reserved_stem(&name) {
        return Err(ServiceError::new(
            "invalid_name",
            "Use a different Markdown file name.",
            false,
        ));
    }
    Ok(name)
}

/** Windows reserves these names regardless of a trailing extension. */
fn has_windows_reserved_stem(name: &str) -> bool {
    let stem = name
        .split('.')
        .next()
        .unwrap_or_default()
        .to_ascii_uppercase();
    matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || stem
            .strip_prefix("COM")
            .or_else(|| stem.strip_prefix("LPT"))
            .is_some_and(|number| {
                matches!(number, "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9")
            })
}

/**
 * Create the destination without clobbering an existing file.
 *
 * A hard link is an atomic same-filesystem no-replace operation. Filesystems
 * that do not support it fall back to a `create_new` copy, which retains the
 * same no-clobber property at the cost of a non-atomic move. The source is not
 * removed until the copy is complete and synced.
 */
fn create_rename_destination(source: &Path, destination: &Path) -> Result<(), ServiceError> {
    match std::fs::hard_link(source, destination) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => Err(ServiceError::new(
            "name_taken",
            "A file with that name already exists.",
            false,
        )),
        Err(error)
            if matches!(
                error.kind(),
                std::io::ErrorKind::Unsupported | std::io::ErrorKind::CrossesDevices
            ) =>
        {
            copy_rename_destination(source, destination)
        }
        Err(_) => Err(fs_error("The Markdown file could not be renamed.")),
    }
}

fn copy_rename_destination(source: &Path, destination: &Path) -> Result<(), ServiceError> {
    let mut input = std::fs::File::open(source)
        .map_err(|_| fs_error("The Markdown file could not be renamed."))?;
    let mut output = match std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(destination)
    {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
            return Err(ServiceError::new(
                "name_taken",
                "A file with that name already exists.",
                false,
            ));
        }
        Err(_) => return Err(fs_error("The Markdown file could not be renamed.")),
    };
    let copied = (|| {
        std::io::copy(&mut input, &mut output)
            .map_err(|_| fs_error("The Markdown file could not be renamed."))?;
        output
            .sync_all()
            .map_err(|_| fs_error("The Markdown file could not be renamed."))
    })();
    if copied.is_err() {
        let _ = std::fs::remove_file(destination);
    }
    copied
}

#[tauri::command(rename_all = "snake_case")]
pub async fn read_file_range(
    path: String,
    offset: u64,
    max_bytes: usize,
    store: tauri::State<'_, Arc<Store>>,
    auth: tauri::State<'_, Arc<AuthService>>,
) -> Result<FileChunk, ServiceError> {
    let user_id = current_user(&auth)?;
    let store = store.inner().clone();
    run_finite_fs(move || {
        let roots = store
            .registered_roots(&user_id)
            .map_err(|_| ServiceError::internal())?;
        let canonical = ensure_registered_path(Path::new(&path), &roots)
            .map_err(|_| fs_error("The repository file is unavailable."))?;
        let metadata = inspect_file(&canonical)?;
        if metadata.mode != FileMode::LargeReadonly {
            return Err(ServiceError::new(
                "unsupported_file",
                "This file does not support chunked text reading.",
                false,
            ));
        }
        let requested_start = offset.min(metadata.size);
        let requested = max_bytes.clamp(1, MAX_CHUNK_BYTES);
        let raw_start = requested_start.saturating_sub(3);
        let mut file = std::fs::File::open(&canonical)
            .map_err(|_| fs_error("The repository file could not be opened."))?;
        file.seek(SeekFrom::Start(raw_start))
            .map_err(|_| fs_error("The repository file could not be read."))?;
        let available = (metadata.size - raw_start) as usize;
        let mut bytes = vec![0_u8; (requested + 7).min(available)];
        let count = file
            .read(&mut bytes)
            .map_err(|_| fs_error("The repository file could not be read."))?;
        bytes.truncate(count);
        let mut skip = (requested_start - raw_start) as usize;
        while skip < bytes.len() && (bytes[skip] & 0b1100_0000) == 0b1000_0000 {
            skip += 1;
        }
        let actual_start = raw_start + skip as u64;
        let mut text_bytes = bytes[skip..].to_vec();
        if text_bytes.len() > requested {
            text_bytes.truncate(requested);
        }
        loop {
            match std::str::from_utf8(&text_bytes) {
                Ok(_) => break,
                Err(error) if error.error_len().is_none() => {
                    text_bytes.truncate(error.valid_up_to())
                }
                Err(_) => {
                    return Err(ServiceError::new(
                        "unsupported_file",
                        "This file is not valid UTF-8 text.",
                        false,
                    ))
                }
            }
        }
        let content = String::from_utf8(text_bytes).map_err(|_| ServiceError::internal())?;
        let next_offset = actual_start + content.len() as u64;
        Ok(FileChunk {
            offset: actual_start,
            next_offset,
            content,
            eof: next_offset >= metadata.size,
        })
    })
    .await
}

#[tauri::command]
pub async fn search_large_file(
    path: String,
    query: String,
    cursor: u64,
    limit: usize,
    store: tauri::State<'_, Arc<Store>>,
    auth: tauri::State<'_, Arc<AuthService>>,
) -> Result<FileSearchPage, ServiceError> {
    if query.is_empty() || query.len() > 1024 {
        return Err(ServiceError::new(
            "invalid_input",
            "Enter a search term up to 1,024 characters.",
            false,
        ));
    }
    let user_id = current_user(&auth)?;
    let store = store.inner().clone();
    run_finite_fs(move || {
        let roots = store
            .registered_roots(&user_id)
            .map_err(|_| ServiceError::internal())?;
        let canonical = ensure_registered_path(Path::new(&path), &roots)
            .map_err(|_| fs_error("The repository file is unavailable."))?;
        let metadata = inspect_file(&canonical)?;
        if metadata.mode != FileMode::LargeReadonly {
            return Err(ServiceError::new(
                "unsupported_file",
                "This file does not support large-file search.",
                false,
            ));
        }
        let needle = query.as_bytes();
        let page_limit = limit.clamp(1, 100);
        let mut file = std::fs::File::open(&canonical)
            .map_err(|_| fs_error("The repository file could not be opened."))?;
        let start = cursor.min(metadata.size);
        file.seek(SeekFrom::Start(start))
            .map_err(|_| fs_error("The repository file could not be searched."))?;
        let mut buffer = vec![0_u8; 256 * 1024];
        let mut carry = Vec::new();
        let mut absolute = start;
        let mut matches = Vec::new();
        while matches.len() < page_limit {
            let count = file
                .read(&mut buffer)
                .map_err(|_| fs_error("The repository file could not be searched."))?;
            if count == 0 {
                break;
            }
            let carry_len = carry.len();
            carry.extend_from_slice(&buffer[..count]);
            for (index, window) in carry.windows(needle.len()).enumerate() {
                if window == needle {
                    let match_offset = absolute.saturating_sub(carry_len as u64) + index as u64;
                    let from = index.saturating_sub(80);
                    let to = (index + needle.len() + 80).min(carry.len());
                    matches.push(FileSearchMatch {
                        offset: match_offset,
                        preview: String::from_utf8_lossy(&carry[from..to])
                            .replace(['\n', '\r'], " "),
                    });
                    if matches.len() >= page_limit {
                        break;
                    }
                }
            }
            absolute += count as u64;
            let overlap = needle.len().saturating_sub(1).min(carry.len());
            carry = carry[carry.len() - overlap..].to_vec();
        }
        Ok(FileSearchPage {
            matches,
            next_cursor: (absolute < metadata.size).then_some(absolute),
        })
    })
    .await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn write_file(
    path: String,
    content: String,
    expected_modified_at: Option<u64>,
    store: tauri::State<'_, Arc<Store>>,
    auth: tauri::State<'_, Arc<AuthService>>,
) -> Result<FileMetadata, ServiceError> {
    let user_id = current_user(&auth)?;
    let store = store.inner().clone();
    run_finite_fs(move || {
        let roots = store
            .registered_roots(&user_id)
            .map_err(|_| ServiceError::internal())?;
        let canonical = ensure_registered_path(Path::new(&path), &roots)
            .map_err(|_| fs_error("The repository file is unavailable."))?;
        save_file_atomically(&canonical, &content, expected_modified_at)
    })
    .await
}

/// Replace one editable file's contents atomically.
///
/// Ordering is deliberate: classify, enforce the size limit, detect a conflicting
/// on-disk change, write a same-directory temp file, flush it, copy the original
/// permissions, atomically rename over the destination, then make the directory
/// entry durable. Any failure removes the temp file, so a partial save is never
/// visible and no stray `.exec-save-*.tmp` is left in the user's repository.
fn save_file_atomically(
    canonical: &Path,
    content: &str,
    expected_modified_at: Option<u64>,
) -> Result<FileMetadata, ServiceError> {
    let before = inspect_file(canonical)?;
    if before.mode != FileMode::Editable || content.len() as u64 > EDITABLE_LIMIT {
        return Err(ServiceError::new(
            "file_too_large",
            "This file is too large to save in the normal editor.",
            false,
        ));
    }
    if expected_modified_at.is_some_and(|expected| expected != before.modified_at) {
        return Err(ServiceError::new(
            "conflict",
            "The file changed on disk. Reopen it before saving.",
            false,
        ));
    }
    let parent = canonical
        .parent()
        .ok_or_else(|| fs_error("The file has no parent folder."))?;
    let permissions = canonical
        .metadata()
        .map_err(|_| fs_error("The repository file is unavailable."))?
        .permissions();
    replace_file_atomically(parent, canonical, content, Some(permissions))?;
    inspect_file(canonical)
}

/// Put `content` at `destination` through a same-directory temporary file and
/// one atomic rename.
///
/// The rename is what makes this safe against everything a partial write would
/// leave behind, and it replaces whatever currently occupies the destination -
/// including a symbolic link - without ever following it. Any failure removes
/// the temporary file, so no stray `.exec-save-*.tmp` is left in a repository.
///
/// `permissions` is applied only when the caller has an original worth
/// preserving. A destination that does not exist yet keeps the process default.
fn replace_file_atomically(
    parent: &Path,
    destination: &Path,
    content: &str,
    permissions: Option<std::fs::Permissions>,
) -> Result<(), ServiceError> {
    let temp = parent.join(format!(".exec-save-{}.tmp", uuid::Uuid::new_v4()));
    let save = (|| -> Result<(), ServiceError> {
        let mut output = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp)
            .map_err(|_| fs_error("A temporary save file could not be created."))?;
        output
            .write_all(content.as_bytes())
            .map_err(|_| fs_error("The repository file could not be saved."))?;
        output
            .sync_all()
            .map_err(|_| fs_error("The repository file could not be saved safely."))?;
        if let Some(permissions) = permissions {
            std::fs::set_permissions(&temp, permissions)
                .map_err(|_| fs_error("File permissions could not be preserved."))?;
        }
        std::fs::rename(&temp, destination)
            .map_err(|_| fs_error("The repository file could not be replaced atomically."))?;
        // The rename is atomic for consistency, but the directory entry itself is
        // only durable once the parent is synced. Without this a crash right after
        // saving can lose an acknowledged write even though the file contents
        // were already flushed.
        sync_parent_directory(parent);
        Ok(())
    })();
    if save.is_err() {
        let _ = std::fs::remove_file(&temp);
    }
    save
}

/// Best-effort durability for a completed rename.
///
/// Deliberately non-fatal: the save already succeeded and is visible, so a
/// platform that cannot sync a directory handle must not turn a good save into
/// a user-facing error. Failures are recorded for diagnostics only.
fn sync_parent_directory(parent: &Path) {
    match std::fs::File::open(parent) {
        // Directory fsync is a no-op on some platforms (notably Windows) and
        // returns an error there rather than failing the save.
        Ok(handle) => {
            if let Err(error) = handle.sync_all() {
                eprintln!("[fs] parent directory sync failed: {}", error.kind());
            }
        }
        Err(error) => eprintln!(
            "[fs] parent directory could not be opened: {}",
            error.kind()
        ),
    }
}

async fn open_registered_path(
    path: String,
    reveal: bool,
    store: Arc<Store>,
    user_id: String,
) -> Result<(), ServiceError> {
    let canonical = registered_file_path(path, store, user_id).await?;
    #[cfg(target_os = "macos")]
    let (program, args): (&str, Vec<OsString>) = if reveal {
        ("open", vec!["-R".into(), canonical.as_os_str().to_owned()])
    } else {
        ("open", vec![canonical.as_os_str().to_owned()])
    };
    #[cfg(target_os = "windows")]
    if !reveal {
        return crate::windows_shell::open_path(canonical.as_os_str()).map_err(|_| {
            ServiceError::new(
                "unavailable",
                "The file could not be opened externally.",
                true,
            )
        });
    }
    #[cfg(target_os = "windows")]
    let (program, args): (&str, Vec<OsString>) = (
        "explorer",
        vec!["/select,".into(), canonical.as_os_str().to_owned()],
    );
    #[cfg(all(not(target_os = "macos"), not(target_os = "windows")))]
    let (program, args): (&str, Vec<OsString>) = if reveal {
        (
            "xdg-open",
            vec![canonical
                .parent()
                .unwrap_or(&canonical)
                .as_os_str()
                .to_owned()],
        )
    } else {
        ("xdg-open", vec![canonical.as_os_str().to_owned()])
    };
    crate::operation::process::run(
        crate::operation::process::ProcessSpec::new(program, crate::operation::policy::FINITE_GIT)
            .args(args)
            .output_limit_bytes(64 * 1024),
        None,
    )
    .await
    .map(|_| ())
    .map_err(|_| {
        ServiceError::new(
            "unavailable",
            "The file could not be opened externally.",
            true,
        )
    })
}

#[tauri::command]
pub async fn reveal_path(
    path: String,
    store: tauri::State<'_, Arc<Store>>,
    auth: tauri::State<'_, Arc<AuthService>>,
) -> Result<(), ServiceError> {
    open_registered_path(path, true, store.inner().clone(), current_user(&auth)?).await
}

#[tauri::command(rename_all = "snake_case")]
pub async fn reveal_workspace_entry(
    thread_id: String,
    path: String,
    store: tauri::State<'_, Arc<Store>>,
    auth: tauri::State<'_, Arc<AuthService>>,
) -> Result<(), ServiceError> {
    let user_id = current_user(&auth)?;
    let store = store.inner().clone();
    let source = run_finite_fs(move || {
        let worktree = workspace_worktree(&store, &user_id, &thread_id)?;
        workspace_entry_path(&worktree, Path::new(&path))
    })
    .await?;
    #[cfg(target_os = "macos")]
    let (program, args): (&str, Vec<OsString>) = (
        "/usr/bin/open",
        vec!["-R".into(), source.as_os_str().to_owned()],
    );
    #[cfg(not(target_os = "macos"))]
    let (program, args): (&str, Vec<OsString>) = (
        "xdg-open",
        vec![source.parent().unwrap_or(&source).as_os_str().to_owned()],
    );
    crate::operation::process::run(
        crate::operation::process::ProcessSpec::new(program, crate::operation::policy::FINITE_GIT)
            .args(args)
            .output_limit_bytes(64 * 1024),
        None,
    )
    .await
    .map(|_| ())
    .map_err(|_| {
        ServiceError::new(
            "unavailable",
            "The item could not be shown in Finder.",
            true,
        )
    })
}

#[tauri::command]
pub async fn open_path_external(
    path: String,
    store: tauri::State<'_, Arc<Store>>,
    auth: tauri::State<'_, Arc<AuthService>>,
) -> Result<(), ServiceError> {
    open_registered_path(path, false, store.inner().clone(), current_user(&auth)?).await
}

pub(crate) fn language_for_path(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|extension| extension.to_str())
        .unwrap_or("")
    {
        "ts" => "typescript",
        "tsx" => "typescriptreact",
        "js" | "mjs" | "cjs" => "javascript",
        "jsx" => "javascriptreact",
        "py" => "python",
        "rs" => "rust",
        "go" => "go",
        "json" => "json",
        "md" | "mdx" => "markdown",
        "html" => "html",
        "css" => "css",
        "scss" => "scss",
        "yaml" | "yml" => "yaml",
        "toml" => "toml",
        "sh" | "bash" | "zsh" => "shell",
        _ => "plaintext",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(label: &str) -> PathBuf {
        let path = std::env::temp_dir().join(format!("exec-fs-{label}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&path).unwrap();
        path
    }

    #[test]
    fn reads_one_level_folders_first_and_hides_git_metadata() {
        let root = temp_dir("read");
        std::fs::create_dir(root.join("z-folder")).unwrap();
        std::fs::write(root.join("a.txt"), "a").unwrap();
        std::fs::create_dir(root.join(".git")).unwrap();

        let entries =
            read_registered_directory(&root, &[root.to_string_lossy().into_owned()]).unwrap();
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0].name, "z-folder");
        assert_eq!(entries[0].kind, FileEntryKind::Folder);
        assert_eq!(entries[1].name, "a.txt");

        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn classifies_file_modes_before_full_content_allocation() {
        fn sparse_text(path: &Path, size: u64) {
            let mut file = std::fs::File::create(path).unwrap();
            file.write_all(&vec![b'a'; SNIFF_BYTES]).unwrap();
            file.set_len(size).unwrap();
        }

        let root = temp_dir("modes");
        let editable = root.join("editable.txt");
        sparse_text(&editable, EDITABLE_LIMIT);
        assert_eq!(inspect_file(&editable).unwrap().mode, FileMode::Editable);

        let large = root.join("large.txt");
        sparse_text(&large, EDITABLE_LIMIT + 1);
        assert_eq!(inspect_file(&large).unwrap().mode, FileMode::LargeReadonly);

        let oversized = root.join("oversized.txt");
        sparse_text(&oversized, LARGE_FILE_LIMIT + 1);
        assert_eq!(
            inspect_file(&oversized).unwrap().mode,
            FileMode::MetadataOnly
        );

        let binary = root.join("binary.dat");
        std::fs::write(&binary, [0, 1, 2, 3]).unwrap();
        let metadata = inspect_file(&binary).unwrap();
        assert_eq!(metadata.mode, FileMode::Binary);
        assert_eq!(metadata.content_kind, ContentKind::Binary);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn atomic_save_replaces_content_preserves_permissions_and_leaves_no_temp_file() {
        let root = temp_dir("save");
        let file = root.join("notes.md");
        std::fs::write(&file, "before").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o640)).unwrap();
        }

        let metadata = save_file_atomically(&file, "after", None).unwrap();

        assert_eq!(std::fs::read_to_string(&file).unwrap(), "after");
        assert_eq!(metadata.size, "after".len() as u64);
        assert_eq!(metadata.mode, FileMode::Editable);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&file).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o640, "original permissions must survive");
        }
        assert!(
            !leftover_temp_files(&root),
            "a completed save must leave no .exec-save temp file"
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn atomic_save_detects_a_conflicting_on_disk_change_without_writing() {
        let root = temp_dir("conflict");
        let file = root.join("notes.md");
        std::fs::write(&file, "on disk").unwrap();
        let stale_modified_at = inspect_file(&file)
            .unwrap()
            .modified_at
            .saturating_sub(5_000);

        let error = save_file_atomically(&file, "mine", Some(stale_modified_at)).unwrap_err();

        assert_eq!(error.code, "conflict");
        assert_eq!(
            std::fs::read_to_string(&file).unwrap(),
            "on disk",
            "a conflicting save must not overwrite the newer file"
        );
        assert!(!leftover_temp_files(&root));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn atomic_save_refuses_content_beyond_the_editable_limit() {
        let root = temp_dir("toolarge");
        let file = root.join("notes.md");
        std::fs::write(&file, "small").unwrap();

        let oversized = "a".repeat(EDITABLE_LIMIT as usize + 1);
        let error = save_file_atomically(&file, &oversized, None).unwrap_err();

        assert_eq!(error.code, "file_too_large");
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "small");
        assert!(!leftover_temp_files(&root));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn markdown_creation_writes_the_document_that_was_saved() {
        let root = temp_dir("markdown-create");

        let metadata = create_markdown_file_in_worktree(&root, "notes", "# Notes\n").unwrap();

        // The extension is added rather than demanded, and the content the
        // person wrote is what lands: creation is a save, not a placeholder.
        assert_eq!(metadata.name, "notes.md");
        assert_eq!(
            std::fs::read_to_string(root.join("notes.md")).unwrap(),
            "# Notes\n"
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn markdown_creation_refuses_a_name_that_is_already_taken() {
        let root = temp_dir("markdown-create-collision");
        std::fs::write(root.join("notes.md"), "existing").unwrap();

        let error = create_markdown_file_in_worktree(&root, "notes.md", "replacement").unwrap_err();

        // Saving a new document over somebody else's file is the worst possible
        // reading of Save, so the name is refused and theirs is untouched.
        assert_eq!(error.code, "name_taken");
        assert_eq!(
            std::fs::read_to_string(root.join("notes.md")).unwrap(),
            "existing"
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn markdown_creation_applies_the_same_name_rule_as_rename() {
        let root = temp_dir("markdown-create-invalid");

        for title in [
            "",
            " ",
            ".md",
            ".hidden",
            "notes.",
            "notes ",
            "CON",
            "folder/name",
        ] {
            let error = create_markdown_file_in_worktree(&root, title, "").unwrap_err();
            assert_eq!(error.code, "invalid_name", "{title} must be refused");
        }
        assert_eq!(
            std::fs::read_dir(&root).unwrap().count(),
            0,
            "nothing is left behind"
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn markdown_rename_rejects_hidden_and_portability_unsafe_names() {
        let root = temp_dir("markdown-invalid-name");
        let source = root.join("notes.md");
        std::fs::write(&source, "notes").unwrap();

        for title in [
            "",
            " ",
            ".md",
            ".hidden",
            "notes.",
            "notes ",
            "CON",
            "folder/name",
        ] {
            let error = rename_markdown_file_in_place(&source, title).unwrap_err();
            assert_eq!(
                error.code, "invalid_name",
                "title {title:?} must be refused"
            );
            assert!(source.exists(), "invalid title must keep the source file");
        }
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn markdown_rename_preserves_dotted_stems_and_refuses_a_taken_destination() {
        let root = temp_dir("markdown-dotted-name");
        let source = root.join("notes.md");
        std::fs::write(&source, "notes").unwrap();

        let renamed = rename_markdown_file_in_place(&source, "design.v2").unwrap();

        assert_eq!(renamed.name, "design.v2.md");
        assert_eq!(
            std::fs::read_to_string(root.join("design.v2.md")).unwrap(),
            "notes"
        );
        std::fs::write(&source, "second").unwrap();
        let error = rename_markdown_file_in_place(&source, "design.v2").unwrap_err();
        assert_eq!(error.code, "name_taken");
        assert_eq!(std::fs::read_to_string(&source).unwrap(), "second");
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn markdown_rename_copy_fallback_never_replaces_an_existing_destination() {
        let root = temp_dir("markdown-copy-rename");
        let source = root.join("notes.md");
        let destination = root.join("renamed.md");
        std::fs::write(&source, "source").unwrap();
        std::fs::write(&destination, "existing").unwrap();

        let error = copy_rename_destination(&source, &destination).unwrap_err();

        assert_eq!(error.code, "name_taken");
        assert_eq!(std::fs::read_to_string(&source).unwrap(), "source");
        assert_eq!(std::fs::read_to_string(&destination).unwrap(), "existing");
        std::fs::remove_dir_all(root).unwrap();
    }

    fn leftover_temp_files(directory: &Path) -> bool {
        std::fs::read_dir(directory).unwrap().any(|entry| {
            entry
                .unwrap()
                .file_name()
                .to_string_lossy()
                .starts_with(".exec-save-")
        })
    }

    #[test]
    fn rejects_paths_outside_registered_roots() {
        let root = temp_dir("root");
        let outside = temp_dir("outside");
        let error = read_registered_directory(&outside, &[root.to_string_lossy().into_owned()])
            .unwrap_err();
        assert_eq!(error, "path is outside the registered workspace");
        std::fs::remove_dir_all(root).unwrap();
        std::fs::remove_dir_all(outside).unwrap();
    }
}
