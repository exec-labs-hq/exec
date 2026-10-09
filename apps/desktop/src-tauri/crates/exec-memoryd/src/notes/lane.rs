use super::{dir::Dir, NoteScope, Result};
use std::path::{Path, PathBuf};

/// Caller authorization is required before constructing a project lane.
#[derive(Clone, Debug)]
pub struct Lane {
    pub(crate) dir: Dir,
    pub(crate) scope: NoteScope,
}
impl Lane {
    pub fn path(&self) -> &Path {
        &self.dir.path
    }
    pub fn scope(&self) -> NoteScope {
        self.scope
    }
    pub(crate) fn personal(notes_root: &Path) -> Result<Self> {
        let root = Dir::open(notes_root, true, true)?;
        Ok(Self {
            dir: root.child("personal", true, true)?,
            scope: NoteScope::Personal,
        })
    }
    pub fn project(checkout: &Path) -> Result<Self> {
        let root = Dir::open(checkout, false, false)?;
        let git = root.path.join(".git");
        let metadata = std::fs::symlink_metadata(&git)?;
        if metadata.file_type().is_symlink() || !(metadata.is_dir() || metadata.is_file()) {
            return Err(super::NoteError::Invalid("invalid checkout marker".into()));
        }
        let exec = root.child(".exec", true, false)?;
        Ok(Self {
            dir: exec.child("memory", true, false)?,
            scope: NoteScope::Project,
        })
    }
    pub(crate) fn reopen(path: &Path, scope: NoteScope) -> Result<Self> {
        Ok(Self {
            dir: Dir::open(path, false, scope == NoteScope::Personal)?,
            scope,
        })
    }
    pub fn absolute_path(&self, filename: &str) -> Result<PathBuf> {
        super::dir::component(filename)?;
        Ok(self.path().join(filename))
    }
}
