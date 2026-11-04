use std::io::Read;
use std::path::Path;

use crate::reliability::ServiceError;

use super::{fs_error, ContentKind, FileMetadata, FileMode};

pub const EDITABLE_LIMIT: u64 = 25 * 1024 * 1024;
const LARGE_FILE_LIMIT: u64 = 100 * 1024 * 1024;
const SNIFF_BYTES: usize = 64 * 1024;

pub fn inspect_file(path: &Path) -> Result<FileMetadata, ServiceError> {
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
    let (content_kind, mode) = classify(&prefix, metadata.len());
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

/// Content kind and mode from the first bytes and the size, so every reader classifies the same way.
pub(super) fn classify(prefix: &[u8], len: u64) -> (ContentKind, FileMode) {
    let invalid_utf8 = std::str::from_utf8(prefix)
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
    } else if len <= EDITABLE_LIMIT {
        FileMode::Editable
    } else if len <= LARGE_FILE_LIMIT {
        FileMode::LargeReadonly
    } else {
        FileMode::MetadataOnly
    };
    (content_kind, mode)
}

pub(super) const SNIFF: usize = SNIFF_BYTES;

pub fn language_for_path(path: &Path) -> &'static str {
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
    use std::io::Write;
    use std::path::Path;

    use super::*;

    fn temp_dir(label: &str) -> std::path::PathBuf {
        let path = std::env::temp_dir().join(format!("exec-fs-{label}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&path).unwrap();
        path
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
}
