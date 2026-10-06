use std::fs::{File, OpenOptions};
use std::io;
use std::path::{Path, PathBuf};

use super::super::paths::refuse;

pub(in crate::exec::runs) struct Dir(PathBuf);

impl Dir {
    pub(in crate::exec::runs) fn open(path: &Path) -> io::Result<Self> {
        let metadata = std::fs::symlink_metadata(path)?;
        if metadata.file_type().is_symlink() {
            return Err(refuse("the report root is a link"));
        }
        if !metadata.is_dir() {
            return Err(refuse("the report root is not a directory"));
        }
        Ok(Self(path.to_path_buf()))
    }

    pub(in crate::exec::runs) fn child(&self, name: &str, create: bool) -> io::Result<Self> {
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

    pub(in crate::exec::runs) fn open_file(&self, name: &str) -> io::Result<File> {
        let path = self.0.join(name);
        let metadata = std::fs::symlink_metadata(&path)?;
        if metadata.file_type().is_symlink() {
            return Err(refuse("the report is a link"));
        }
        if !metadata.is_file() {
            return Err(refuse("the report is not a regular file"));
        }
        File::open(path)
    }

    pub(in crate::exec::runs) fn write_create_or_identical(
        &self,
        name: &str,
        contents: &[u8],
    ) -> io::Result<()> {
        use std::io::{Read, Write};

        let destination = self.0.join(name);
        let staging = self.0.join(format!(".report-{}.tmp", uuid::Uuid::new_v4()));
        let result = (|| -> io::Result<()> {
            let mut file = OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&staging)?;
            file.write_all(contents)?;
            file.sync_all()?;
            match std::fs::hard_link(&staging, &destination) {
                Ok(()) => Ok(()),
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
                    let mut existing = self.open_file(name)?;
                    if existing.metadata()?.len() != contents.len() as u64 {
                        return Err(refuse("a different report already exists"));
                    }
                    let mut existing_bytes = Vec::with_capacity(contents.len());
                    existing.read_to_end(&mut existing_bytes)?;
                    if existing_bytes == contents {
                        Ok(())
                    } else {
                        Err(refuse("a different report already exists"))
                    }
                }
                Err(error) => Err(error),
            }
        })();
        let _ = std::fs::remove_file(&staging);
        result
    }

    pub(in crate::exec::runs) fn entries(&self) -> io::Result<Vec<String>> {
        std::fs::read_dir(&self.0)?
            .map(|entry| entry.map(|entry| entry.file_name().to_string_lossy().into_owned()))
            .collect()
    }
}
