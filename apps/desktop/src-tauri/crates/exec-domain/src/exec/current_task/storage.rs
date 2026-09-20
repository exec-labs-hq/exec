use std::io;
use std::path::{Path, PathBuf};

use crate::reliability::ServiceError;

use super::super::{
    digest_hex, disk_error, ensure_ignore_rule, read_bounded, replace_file_atomic,
    resolve_exec_directory, GOALS_DIR,
};
use super::parser::parse_declaration;
use super::types::{CURRENT_TASK_FILE, MAX_DECLARATION_BYTES};
use super::{CurrentTaskDeclaration, CurrentTaskRead, CURRENT_TASK_IGNORE_RULE};

pub fn progress_segments(slug: &str) -> [&str; 4] {
    [".exec", GOALS_DIR, slug, "progress"]
}

pub fn resolve_current_task_path(root: &Path, slug: &str, create: bool) -> io::Result<PathBuf> {
    let directory = resolve_exec_directory(
        root,
        &progress_segments(slug),
        create,
        "the plan progress location is not a directory inside the worktree",
    )?;
    Ok(directory.join(CURRENT_TASK_FILE))
}

pub fn read_declaration(root: &Path, slug: &str) -> CurrentTaskRead {
    let path = match resolve_current_task_path(root, slug, false) {
        Ok(path) => path,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return CurrentTaskRead::absent(),
        Err(_) => return CurrentTaskRead::rejected("unsafe_location"),
    };
    let bytes = match read_bounded(&path, MAX_DECLARATION_BYTES) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return CurrentTaskRead::absent(),
        Err(error) if error.kind() == io::ErrorKind::InvalidData => {
            return CurrentTaskRead::rejected("not_bounded_file")
        }
        Err(_) => return CurrentTaskRead::rejected("unreadable"),
    };

    if bytes.iter().all(|b| b.is_ascii_whitespace()) {
        return CurrentTaskRead::absent();
    }

    match parse_declaration(&bytes) {
        Ok((exec_task_id, status, note)) => CurrentTaskRead {
            declaration: Some(CurrentTaskDeclaration {
                exec_task_id,
                status,
                note,
                digest: digest_hex(&bytes),
            }),
            reason: None,
        },
        Err(reason) => CurrentTaskRead::rejected(reason),
    }
}

pub fn prepare_declaration(root: &Path, slug: &str) -> Result<(), ServiceError> {
    ensure_ignore_rule(root, CURRENT_TASK_IGNORE_RULE).map_err(|_| disk_error())?;
    let path = resolve_current_task_path(root, slug, true).map_err(|_| disk_error())?;
    replace_file_atomic(&path, b"").map_err(|_| disk_error())
}
