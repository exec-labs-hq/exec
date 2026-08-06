use std::ffi::OsString;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde::Serialize;
use tauri::AppHandle;
use tauri_plugin_dialog::DialogExt;

use crate::auth::AuthService;
use crate::reliability::ServiceError;
use crate::store::Store;

const FINITE_FS_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(30);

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

async fn run_finite_fs<T, F>(work: F) -> Result<T, ServiceError>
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

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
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
    let temp = parent.join(format!(".exec-save-{}.tmp", uuid::Uuid::new_v4()));
    let permissions = canonical
        .metadata()
        .map_err(|_| fs_error("The repository file is unavailable."))?
        .permissions();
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
        std::fs::set_permissions(&temp, permissions)
            .map_err(|_| fs_error("File permissions could not be preserved."))?;
        std::fs::rename(&temp, canonical)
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
    save?;
    inspect_file(canonical)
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

#[tauri::command]
pub async fn open_path_external(
    path: String,
    store: tauri::State<'_, Arc<Store>>,
    auth: tauri::State<'_, Arc<AuthService>>,
) -> Result<(), ServiceError> {
    open_registered_path(path, false, store.inner().clone(), current_user(&auth)?).await
}

fn language_for_path(path: &Path) -> &'static str {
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
