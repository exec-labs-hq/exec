//! The `.exec/` disk projector: disk is the authoritative content store.
//!
//! Generic `.exec` filesystem helpers for Loop and Run data.
//!
//! Every renderer-supplied path is validated against a registered repository
//! root, so a Loop or Run can never write outside its real worktree.

pub mod file_cache;
pub mod file_channel;
pub mod loops;
pub mod plan;
pub mod review;
pub mod runs;

use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;

use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::fs::ensure_registered_path;
use crate::reliability::ServiceError;
use crate::store::Store;

mod atomic_files;
pub use atomic_files::*;
mod authorization;
pub use authorization::*;
mod errors;
pub use errors::*;
mod scaffold;
pub use scaffold::scaffold_repository;
mod types;
pub use types::*;
mod workspace_files;
pub use workspace_files::*;

#[cfg(test)]
mod file_cache_tests;
