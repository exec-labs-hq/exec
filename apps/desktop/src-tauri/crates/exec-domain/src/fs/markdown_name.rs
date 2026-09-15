use std::path::Path;

use crate::reliability::ServiceError;

use super::{fs_error, has_windows_reserved_stem};

/// One Markdown file name rule, for creating and for renaming.
///
/// They were the same rule written once, in rename, until a new document could
/// be named before it existed. Two copies of a validation rule is two answers
/// to "is this name allowed", and the person meets whichever one they happen to
/// reach first.
pub fn markdown_file_name(title: &str, extension: &str) -> Result<String, ServiceError> {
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

/**
 * Create the destination without clobbering an existing file.
 *
 * A hard link is an atomic same-filesystem no-replace operation. Filesystems
 * that do not support it fall back to a `create_new` copy, which retains the
 * same no-clobber property at the cost of a non-atomic move. The source is not
 * removed until the copy is complete and synced.
 */
pub fn create_rename_destination(source: &Path, destination: &Path) -> Result<(), ServiceError> {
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

pub fn copy_rename_destination(source: &Path, destination: &Path) -> Result<(), ServiceError> {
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

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(label: &str) -> std::path::PathBuf {
        let path = std::env::temp_dir().join(format!("exec-fs-{label}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&path).unwrap();
        path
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
}
