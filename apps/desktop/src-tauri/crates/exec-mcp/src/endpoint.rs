//! Where the hub listens.

use std::ffi::{CStr, OsString};
use std::os::unix::ffi::OsStringExt;
use std::path::PathBuf;

const SOCKET_ENV: &str = "EXEC_MCP_SOCKET";
const SOCKET_NAME: &str = "mcp.sock";
const APP_DIRECTORY: &str = "com.exec.app";

/// `EXEC_MCP_SOCKET` when Exec launched this agent, otherwise Exec's standard
/// data directory. Agents may start MCP servers with a scrubbed environment,
/// so the home directory falls back to the OS user database when `HOME` is
/// unset.
pub(crate) fn socket_path() -> Result<PathBuf, &'static str> {
    if let Some(path) = std::env::var_os(SOCKET_ENV) {
        let path = PathBuf::from(path);
        return if path.is_absolute() {
            Ok(path)
        } else {
            Err("EXEC_MCP_SOCKET must be an absolute path")
        };
    }
    let home = home_directory().ok_or("the home directory could not be found")?;
    Ok(data_root(home).join(SOCKET_NAME))
}

#[cfg(target_os = "macos")]
pub(crate) fn installed_socket_path() -> Option<PathBuf> {
    Some(data_root(home_from_user_database()?).join(SOCKET_NAME))
}

#[cfg(target_os = "macos")]
fn data_root(home: PathBuf) -> PathBuf {
    home.join("Library/Application Support").join(APP_DIRECTORY)
}

#[cfg(not(target_os = "macos"))]
fn data_root(home: PathBuf) -> PathBuf {
    std::env::var_os("XDG_DATA_HOME")
        .map(PathBuf::from)
        .filter(|base| base.is_absolute())
        .unwrap_or_else(|| home.join(".local/share"))
        .join(APP_DIRECTORY)
}

fn home_directory() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .map(PathBuf::from)
        .filter(|home| home.is_absolute())
        .or_else(home_from_user_database)
}

fn home_from_user_database() -> Option<PathBuf> {
    let mut buffer = vec![0_u8; 16 * 1024];
    // SAFETY: an all-zero `passwd` is a valid out-parameter for getpwuid_r.
    let mut entry: libc::passwd = unsafe { std::mem::zeroed() };
    let mut found: *mut libc::passwd = std::ptr::null_mut();
    // SAFETY: every pointer references a live local of the declared size, and
    // geteuid cannot fail. getpwuid_r writes only into `entry` and `buffer`.
    let result = unsafe {
        libc::getpwuid_r(
            libc::geteuid(),
            &mut entry,
            buffer.as_mut_ptr().cast(),
            buffer.len(),
            &mut found,
        )
    };
    if result != 0 || found.is_null() || entry.pw_dir.is_null() {
        return None;
    }
    // SAFETY: on success `pw_dir` is a NUL-terminated string inside `buffer`,
    // which outlives this borrow.
    let directory = unsafe { CStr::from_ptr(entry.pw_dir) }.to_bytes().to_vec();
    Some(PathBuf::from(OsString::from_vec(directory))).filter(|home| home.is_absolute())
}

#[cfg(test)]
mod tests {
    #[test]
    fn the_user_database_knows_this_users_home() {
        let home = super::home_from_user_database().expect("a home directory");
        assert!(home.is_absolute());
    }
}
