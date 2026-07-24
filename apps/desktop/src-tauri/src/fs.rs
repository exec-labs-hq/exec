use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde::Serialize;
use tauri::AppHandle;
use tauri_plugin_dialog::DialogExt;

use crate::auth::AuthService;
use crate::store::Store;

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
/// project before `read_dir` accepts it.
#[tauri::command]
pub async fn pick_folder(app: AppHandle, title: Option<String>) -> Result<Option<String>, String> {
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
                    .map_err(|error| error.to_string())
            })
            .transpose();
        let _ = sender.send(result);
    });

    receiver
        .await
        .map_err(|_| "folder picker closed unexpectedly".to_string())?
}

/// Reads exactly one directory level. For example, requesting `<worktree>/src`
/// returns `src/main.ts` and `src/components`, but never walks their children.
#[tauri::command]
pub fn read_dir(
    path: String,
    store: tauri::State<'_, Arc<Store>>,
    auth: tauri::State<'_, Arc<AuthService>>,
) -> Result<Vec<FileEntry>, String> {
    let user_id = auth
        .current_user_id()
        .ok_or_else(|| "signed_out".to_string())?;
    let roots = store.registered_roots(&user_id)?;
    read_registered_directory(Path::new(&path), &roots)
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
        // `.git` is implementation state rather than project content and can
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

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileContents {
    pub content: String,
    pub language: String,
    pub read_only: bool,
}

#[tauri::command]
pub fn read_file(
    path: String,
    store: tauri::State<'_, Arc<Store>>,
    auth: tauri::State<'_, Arc<AuthService>>,
) -> Result<FileContents, String> {
    let user_id = auth
        .current_user_id()
        .ok_or_else(|| "signed_out".to_string())?;
    let canonical = ensure_registered_path(Path::new(&path), &store.registered_roots(&user_id)?)?;
    if !canonical.is_file() {
        return Err("path is not a file".into());
    }
    let bytes = std::fs::read(&canonical).map_err(|error| error.to_string())?;
    const EDITABLE_LIMIT: usize = 2 * 1024 * 1024;
    let mut content = String::from_utf8(bytes)
        .map_err(|_| "binary files cannot be opened in the text editor".to_string())?;
    let read_only = content.len() > EDITABLE_LIMIT;
    if read_only {
        let mut boundary = EDITABLE_LIMIT;
        while !content.is_char_boundary(boundary) {
            boundary -= 1;
        }
        content.truncate(boundary);
    }
    Ok(FileContents {
        content,
        language: language_for_path(&canonical).into(),
        read_only,
    })
}

#[tauri::command]
pub fn write_file(
    path: String,
    content: String,
    store: tauri::State<'_, Arc<Store>>,
    auth: tauri::State<'_, Arc<AuthService>>,
) -> Result<(), String> {
    let user_id = auth
        .current_user_id()
        .ok_or_else(|| "signed_out".to_string())?;
    let canonical = ensure_registered_path(Path::new(&path), &store.registered_roots(&user_id)?)?;
    if !canonical.is_file() {
        return Err("path is not a file".into());
    }
    if content.len() > 5 * 1024 * 1024 {
        return Err("file is too large to save from the editor".into());
    }
    std::fs::write(canonical, content).map_err(|error| error.to_string())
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
        let path = std::env::temp_dir().join(format!("vox-fs-{label}-{}", uuid::Uuid::new_v4()));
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
