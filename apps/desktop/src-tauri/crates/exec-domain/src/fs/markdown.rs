use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use crate::reliability::ServiceError;
use crate::store::{Store, ThreadKind};

use super::{
    create_rename_destination, ensure_registered_path, fs_error, inspect_file, markdown_file_name,
    sync_parent_directory, FileMetadata, FileMode, MARKDOWN_EXTENSION,
};

/// The active repository worktree one Markdown command may act inside.
///
/// Shared by creation, rename, and restore so all three answer "which folder"
/// the same way: from the thread, never from a renderer-supplied path.
pub fn markdown_worktree(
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

/// Create the named Markdown file exclusively. A name already present is refused
/// as `name_taken`: choosing another name is the caller's decision, and
/// `create_new` closes the check-and-create race without ever overwriting a
/// person's file.
pub fn create_markdown_file_in_worktree(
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

pub fn rename_markdown_file_in_thread(
    store: &Arc<Store>,
    user_id: &str,
    thread_id: &str,
    path: &str,
    title: &str,
) -> Result<FileMetadata, ServiceError> {
    let worktree = markdown_worktree(store, user_id, thread_id, "renaming")?;
    let roots = store
        .registered_roots(user_id)
        .map_err(|_| ServiceError::internal())?;
    let source = ensure_registered_path(Path::new(path), &roots)
        .map_err(|_| fs_error("The Markdown file is unavailable."))?;
    if !source.starts_with(&worktree) {
        return Err(ServiceError::new(
            "invalid_path",
            "The Markdown file is outside the active workspace.",
            false,
        ));
    }
    rename_markdown_file_in_place(&source, title)
}

/// Rename by creating a same-filesystem hard link before removing the old
/// name. Unlike a platform rename, this never overwrites a concurrently
/// created destination. If cleanup fails both names remain, preserving data.
pub fn rename_markdown_file_in_place(
    source: &Path,
    title: &str,
) -> Result<FileMetadata, ServiceError> {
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

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(label: &str) -> PathBuf {
        let path = std::env::temp_dir().join(format!("exec-fs-{label}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&path).unwrap();
        path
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
}
