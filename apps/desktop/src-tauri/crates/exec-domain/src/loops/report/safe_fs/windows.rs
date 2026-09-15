use std::fs::File;
use std::io;
use std::path::{Path, PathBuf};

use super::super::paths::refuse;

pub struct Dir(PathBuf);

impl Dir {
    pub fn open(path: &Path) -> io::Result<Self> {
        let metadata = std::fs::symlink_metadata(path)?;
        if metadata.file_type().is_symlink() {
            return Err(refuse("the report root is a link"));
        }
        if !metadata.is_dir() {
            return Err(refuse("the report root is not a directory"));
        }
        Ok(Self(path.to_path_buf()))
    }

    pub fn child(&self, name: &str, create: bool) -> io::Result<Self> {
        let path = self.0.join(name);
        match std::fs::symlink_metadata(&path) {
            Ok(metadata) if metadata.file_type().is_symlink() => {
                Err(refuse("a report path component is a link"))
            }
            Ok(metadata) if metadata.is_dir() => Ok(Self(path)),
            Ok(_) => Err(refuse("a report path component is not a directory")),
            Err(error) if error.kind() == io::ErrorKind::NotFound && create => {
                match std::fs::create_dir(&path) {
                    Ok(()) => Ok(Self(path)),
                    Err(error) if error.kind() == io::ErrorKind::AlreadyExists => Self::open(&path),
                    Err(error) => Err(error),
                }
            }
            Err(error) => Err(error),
        }
    }

    pub fn open_file(&self, name: &str) -> io::Result<File> {
        let path = self.0.join(name);
        let metadata = std::fs::symlink_metadata(&path)?;
        if metadata.file_type().is_symlink() {
            return Err(refuse("the report is a link"));
        }
        File::open(path)
    }

    pub fn write_atomic(&self, name: &str, contents: &[u8]) -> io::Result<()> {
        use std::io::Write;
        let path = self.0.join(name);
        match std::fs::symlink_metadata(&path) {
            Ok(metadata) if metadata.file_type().is_symlink() => {
                return Err(refuse("the report path is a link"))
            }
            Ok(metadata) if metadata.is_dir() => {
                return Err(refuse("the report path is a directory"))
            }
            Ok(_) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(error),
        }
        let temporary = self.0.join(format!(".report-{}.tmp", uuid::Uuid::new_v4()));
        let result = (|| -> io::Result<()> {
            let mut file = File::create(&temporary)?;
            file.write_all(contents)?;
            file.sync_all()?;
            std::fs::rename(&temporary, &path)
        })();
        if result.is_err() {
            let _ = std::fs::remove_file(&temporary);
        }
        result
    }
}
