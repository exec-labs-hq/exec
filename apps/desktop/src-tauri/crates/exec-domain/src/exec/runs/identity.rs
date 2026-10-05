//! Immutable Run identity retained beside its durable artifacts.

use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::Path;

use serde::{Deserialize, Serialize};

use super::base::RecordBase;
use crate::exec::{fsync_dir, read_bounded};

const MAX_IDENTITY_BYTES: usize = 1024;

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RunIdentity {
    pub attempt_no: i64,
}

pub(crate) fn write_run_identity(
    root: &Path,
    base: RecordBase<'_>,
    run_id: &str,
    attempt_no: i64,
) -> io::Result<()> {
    let identity = RunIdentity { attempt_no };
    validate_run_identity(&identity)?;
    write_identity(
        &base.run_dir(root, run_id, false)?.join("identity.json"),
        &identity,
    )
}

#[cfg(test)]
pub(crate) fn read_run_identity_in_dir(directory: &Path) -> io::Result<Option<RunIdentity>> {
    read_identity(&directory.join("identity.json"), validate_run_identity)
}

fn write_identity<T: Serialize>(path: &Path, identity: &T) -> io::Result<()> {
    refuse_link(path)?;
    let bytes = serde_json::to_vec_pretty(identity).map_err(io::Error::other)?;
    if bytes.len() > MAX_IDENTITY_BYTES {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Run identity exceeds its bound",
        ));
    }
    match OpenOptions::new().write(true).create_new(true).open(path) {
        Ok(mut file) => {
            file.write_all(&bytes)?;
            file.sync_all()?;
            fsync_dir(path.parent().expect("Run identity has a parent"))
        }
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
            refuse_link(path)?;
            if read_bounded(path, MAX_IDENTITY_BYTES as u64)? == bytes {
                Ok(())
            } else {
                Err(io::Error::new(
                    io::ErrorKind::AlreadyExists,
                    "immutable Run identity already differs",
                ))
            }
        }
        Err(error) => Err(error),
    }
}

#[cfg(test)]
fn read_identity<T>(path: &Path, validate: fn(&T) -> io::Result<()>) -> io::Result<Option<T>>
where
    T: for<'a> Deserialize<'a>,
{
    match fs::symlink_metadata(path) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
        Ok(metadata) if metadata.file_type().is_symlink() || !metadata.is_file() => Err(
            io::Error::new(io::ErrorKind::InvalidData, "Run identity is unsafe"),
        ),
        Ok(_) => {
            let identity = serde_json::from_slice(&read_bounded(path, MAX_IDENTITY_BYTES as u64)?)
                .map_err(|_| {
                    io::Error::new(io::ErrorKind::InvalidData, "Run identity is not valid JSON")
                })?;
            validate(&identity)?;
            Ok(Some(identity))
        }
    }
}

fn validate_run_identity(identity: &RunIdentity) -> io::Result<()> {
    if identity.attempt_no < 1 {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Run attempt is not valid",
        ));
    }
    Ok(())
}

fn refuse_link(path: &Path) -> io::Result<()> {
    match fs::symlink_metadata(path) {
        Ok(metadata) if metadata.file_type().is_symlink() => Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "Run identity is a symbolic link",
        )),
        Ok(_) | Err(_) => Ok(()),
    }
}
