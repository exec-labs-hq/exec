//! Immutable Goal and Run identities retained beside their durable artifacts.

use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::Path;

use serde::{Deserialize, Serialize};

use super::layout::{goal_dir, run_dir};
use crate::exec::{fsync_dir, read_bounded};

const MAX_IDENTITY_BYTES: usize = 1024;

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub(crate) struct GoalIdentity {
    pub key: String,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RunIdentity {
    pub attempt_no: i64,
}

pub(crate) fn write_goal_identity(root: &Path, slug: &str, key: &str) -> io::Result<()> {
    let identity = GoalIdentity {
        key: key.to_owned(),
    };
    validate_goal_identity(&identity)?;
    write_identity(
        &goal_dir(root, slug, true)?.join("identity.json"),
        &identity,
    )
}

pub(crate) fn write_run_identity(
    root: &Path,
    slug: &str,
    run_id: &str,
    attempt_no: i64,
) -> io::Result<()> {
    let identity = RunIdentity { attempt_no };
    validate_run_identity(&identity)?;
    write_identity(
        &run_dir(root, slug, run_id, false)?.join("identity.json"),
        &identity,
    )
}

#[cfg(test)]
pub(crate) fn read_goal_identity_in_dir(directory: &Path) -> io::Result<Option<GoalIdentity>> {
    read_identity(&directory.join("identity.json"), validate_goal_identity)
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
            "Goal identity exceeds its bound",
        ));
    }
    match OpenOptions::new().write(true).create_new(true).open(path) {
        Ok(mut file) => {
            file.write_all(&bytes)?;
            file.sync_all()?;
            fsync_dir(path.parent().expect("Goal identity has a parent"))
        }
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
            refuse_link(path)?;
            if read_bounded(path, MAX_IDENTITY_BYTES as u64)? == bytes {
                Ok(())
            } else {
                Err(io::Error::new(
                    io::ErrorKind::AlreadyExists,
                    "immutable Goal identity already differs",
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
            io::Error::new(io::ErrorKind::InvalidData, "Goal identity is unsafe"),
        ),
        Ok(_) => {
            let identity = serde_json::from_slice(&read_bounded(path, MAX_IDENTITY_BYTES as u64)?)
                .map_err(|_| {
                    io::Error::new(
                        io::ErrorKind::InvalidData,
                        "Goal identity is not valid JSON",
                    )
                })?;
            validate(&identity)?;
            Ok(Some(identity))
        }
    }
}

fn validate_goal_identity(identity: &GoalIdentity) -> io::Result<()> {
    let Some((prefix, sequence)) = identity.key.split_once('-') else {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Goal key is not valid",
        ));
    };
    if prefix.is_empty()
        || prefix.len() > 32
        || !prefix
            .bytes()
            .all(|byte| byte.is_ascii_uppercase() || byte.is_ascii_digit())
        || sequence.is_empty()
        || !sequence.bytes().all(|byte| byte.is_ascii_digit())
        || sequence
            .parse::<i64>()
            .ok()
            .filter(|value| *value > 0)
            .is_none()
    {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "Goal key is not valid",
        ));
    }
    Ok(())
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
            "Goal identity is a symbolic link",
        )),
        Ok(_) | Err(_) => Ok(()),
    }
}
