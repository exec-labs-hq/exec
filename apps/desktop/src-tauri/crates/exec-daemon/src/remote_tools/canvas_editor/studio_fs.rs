//! Bounded metadata and descriptor-scoped files for the remote Studio provider.

use std::fs::File;
use std::io::{self, Write};
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};

use exec_domain::fs::{
    scoped_directory_names, scoped_open_directory, scoped_write_with, try_pin_regular_file,
};
use exec_mcp_protocol::tool::{ErrorCode, ToolError};
use serde_json::{json, Value};

pub(super) const STUDIO_ROOT: &str = ".exec/studio";
pub(super) const METADATA_LIMIT: u64 = 5 * 1024 * 1024;
const LIST_BYTES: u64 = 16 * 1024 * 1024;
const LIST_ENTRIES: usize = 1024;
const PROJECT_ENTRIES: usize = 8192;
const PROJECT_DEPTH: usize = 32;

pub(super) fn doc_relative(id: &str) -> Result<PathBuf, ToolError> {
    project_file(id, "json")
}

pub(super) fn project_relative(id: &str) -> Result<PathBuf, ToolError> {
    project_file(id, "canvas")
}

fn project_file(id: &str, extension: &str) -> Result<PathBuf, ToolError> {
    if !exec_mcp_protocol::canvas::project_id(id) {
        return Err(ToolError::new(
            ErrorCode::InvalidArguments,
            "Invalid canvas/video project id.",
        ));
    }
    Ok(Path::new(STUDIO_ROOT).join(format!("{id}.{extension}")))
}

pub(super) fn read_regular(root: &Path, relative: &Path, limit: u64) -> io::Result<Vec<u8>> {
    let mut file = try_pin_regular_file(root, relative)?;
    let mut bytes = Vec::new();
    file.copy_bounded(limit, &mut bytes)?;
    Ok(bytes)
}

pub(super) fn read_document(root: &Path, id: &str) -> Result<Value, ToolError> {
    let bytes = read_regular(root, &doc_relative(id)?, METADATA_LIMIT).map_err(|error| {
        if error.kind() == io::ErrorKind::FileTooLarge {
            size_error()
        } else {
            ToolError::new(ErrorCode::NotFound, "Project not found in this workspace.")
        }
    })?;
    serde_json::from_slice(&bytes)
        .map_err(|_| ToolError::new(ErrorCode::ToolFailed, "Corrupt project document."))
}

pub(super) fn write_document(
    root: &Path,
    relative: &Path,
    document: &Value,
) -> Result<(), ToolError> {
    scoped_write_with(root, relative, |file| {
        serde_json::to_writer_pretty(CappedWriter(file, METADATA_LIMIT), document).map_err(
            |error| {
                error
                    .io_error_kind()
                    .unwrap_or(io::ErrorKind::InvalidData)
                    .into()
            },
        )
    })
    .map_err(|error| {
        if error.kind() == io::ErrorKind::FileTooLarge {
            size_error()
        } else {
            filesystem_error()
        }
    })
}

struct CappedWriter<'a>(&'a mut File, u64);

impl Write for CappedWriter<'_> {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        if bytes.len() as u64 > self.1 {
            return Err(io::ErrorKind::FileTooLarge.into());
        }
        let count = self.0.write(bytes)?;
        self.1 -= count as u64;
        Ok(count)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.0.flush()
    }
}

pub(super) fn list_documents(root: &Path) -> Vec<Value> {
    let mut output = Vec::new();
    let Ok(entries) = scoped_directory_names(root, Path::new(STUDIO_ROOT)) else {
        return output;
    };
    let mut remaining = LIST_BYTES;
    for name in entries.take(LIST_ENTRIES).filter_map(Result::ok) {
        let file_name = Path::new(&name);
        if file_name.extension().and_then(|ext| ext.to_str()) != Some("json") {
            continue;
        }
        let Some(id) = file_name.file_stem().and_then(|stem| stem.to_str()) else {
            continue;
        };
        let Ok(relative) = doc_relative(id) else {
            continue;
        };
        let Ok(bytes) = read_regular(root, &relative, remaining.min(METADATA_LIMIT)) else {
            continue;
        };
        remaining -= bytes.len() as u64;
        let Ok(doc) = serde_json::from_slice::<Value>(&bytes) else {
            continue;
        };
        if doc["id"].as_str() != Some(id) {
            continue;
        }
        let label = |name: &str| {
            doc.get(name)
                .and_then(Value::as_str)
                .filter(|v| v.len() <= 1024)
        };
        output.push(json!({
            "canvas": id,
            "title": label("title"),
            "kind": label("kind"),
            "draft": doc["draft"].as_bool(),
            "updatedAt": label("updatedAt"),
        }));
        if remaining == 0 {
            break;
        }
    }
    output
}

pub(super) struct CheckedDirectory {
    pub path: PathBuf,
    relative: PathBuf,
    descriptor: File,
}

impl CheckedDirectory {
    pub(super) fn open(root: &Path, relative: PathBuf, create: bool) -> Result<Self, ToolError> {
        let descriptor =
            scoped_open_directory(root, &relative, create).map_err(|_| filesystem_error())?;
        Ok(Self {
            path: root.join(&relative),
            relative,
            descriptor,
        })
    }

    pub(super) fn verify(&self, root: &Path) -> Result<(), ToolError> {
        let verified = || -> io::Result<bool> {
            let pinned = self.descriptor.metadata()?;
            let current = scoped_open_directory(root, &self.relative, false)?.metadata()?;
            Ok((pinned.dev(), pinned.ino()) == (current.dev(), current.ino()))
        };
        if !verified().is_ok_and(|same| same) {
            return Err(filesystem_error());
        }
        Ok(())
    }

    pub(super) fn verify_project(&self, root: &Path) -> Result<(), ToolError> {
        self.verify(root)?;
        let mut entries_left = PROJECT_ENTRIES;
        plain_project_tree(root, &self.relative, &mut entries_left, 0)
            .map_err(|_| filesystem_error())
    }
}

fn plain_project_tree(
    root: &Path,
    relative: &Path,
    entries_left: &mut usize,
    depth: usize,
) -> io::Result<()> {
    if depth >= PROJECT_DEPTH {
        return Err(io::ErrorKind::InvalidData.into());
    }
    for name in scoped_directory_names(root, relative)? {
        *entries_left = entries_left
            .checked_sub(1)
            .ok_or(io::ErrorKind::InvalidData)?;
        let child = relative.join(name?);
        match scoped_open_directory(root, &child, false) {
            Ok(_) => plain_project_tree(root, &child, entries_left, depth + 1)?,
            Err(error) if error.kind() == io::ErrorKind::NotADirectory => {
                try_pin_regular_file(root, &child)?;
            }
            Err(error) => return Err(error),
        }
    }
    Ok(())
}

pub(super) fn copy_regular(
    source_root: &Path,
    source: &Path,
    limit: u64,
    target_root: &Path,
    target: &Path,
) -> io::Result<u64> {
    let mut input = try_pin_regular_file(source_root, source)?;
    let mut size = 0;
    scoped_write_with(target_root, target, |output| {
        size = input.copy_bounded(limit, output)?;
        Ok(())
    })?;
    Ok(size)
}

pub(super) fn filesystem_error() -> ToolError {
    ToolError::new(
        ErrorCode::ToolFailed,
        "Could not access project files in this workspace.",
    )
}

fn size_error() -> ToolError {
    ToolError::new(
        ErrorCode::InvalidArguments,
        "Canvas or video project metadata exceeds 5 MiB.",
    )
}
