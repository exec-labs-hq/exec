//! Discovery for OpenCode.
//!
//! OpenCode keeps every session in one SQLite database, `opencode.db`, inside its data
//! directory: `$XDG_DATA_HOME/opencode`, or `~/.local/share/opencode` when that is unset.

use std::ffi::OsStr;
use std::path::{Path, PathBuf};

use crate::path_policy::contains_symlink;

/// The database file inside the data directory.
pub const DATABASE_FILE: &str = "opencode.db";

pub fn detect_primary_root(user_home: &Path) -> Option<PathBuf> {
    let root = data_root(user_home, std::env::var_os("XDG_DATA_HOME").as_deref());
    (root.is_dir() && !contains_symlink(&root)).then_some(root)
}

fn data_root(user_home: &Path, xdg_data_home: Option<&OsStr>) -> PathBuf {
    xdg_data_home
        .filter(|value| !value.is_empty())
        .map_or_else(|| user_home.join(".local").join("share"), PathBuf::from)
        .join("opencode")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_data_directory_follows_xdg_data_home_when_it_is_set() {
        let home = Path::new("/home/me");
        assert_eq!(
            data_root(home, None),
            Path::new("/home/me/.local/share/opencode")
        );
        assert_eq!(
            data_root(home, Some(OsStr::new(""))),
            Path::new("/home/me/.local/share/opencode")
        );
        assert_eq!(
            data_root(home, Some(OsStr::new("/data"))),
            Path::new("/data/opencode")
        );
    }
}
