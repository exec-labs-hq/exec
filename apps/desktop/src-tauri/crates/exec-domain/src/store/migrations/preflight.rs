use std::fmt;
use std::io;
use std::path::{Path, PathBuf};

use rusqlite::{Connection, OpenFlags};

use super::{history, MigrationControl, MigrationError, MigrationPhase};

const MINIMUM_SPACE: u64 = 512 * 1024 * 1024;
const MINIMUM_WAL_RESERVE: u64 = 64 * 1024 * 1024;

/// Reasons the application cannot start opening the local database.
#[derive(Debug)]
pub enum MigrationPreflightError {
    Database(MigrationError),
    Corrupt,
    InsufficientSpace { required: u64, available: u64 },
    Io(io::Error),
}

impl fmt::Display for MigrationPreflightError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Database(
                error @ (MigrationError::UnsupportedLegacy { .. }
                | MigrationError::IncompatibleHistory),
            ) => fmt::Display::fmt(error, formatter),
            Self::Database(_) | Self::Corrupt | Self::Io(_) => {
                write!(formatter, "Exec could not verify its local data.")
            }
            Self::InsufficientSpace {
                required,
                available,
            } => write!(
                formatter,
                "Exec needs {} more bytes of free space to open local conversations.",
                required.saturating_sub(*available)
            ),
        }
    }
}

impl std::error::Error for MigrationPreflightError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Database(error) => Some(error),
            Self::Io(error) => Some(error),
            Self::Corrupt | Self::InsufficientSpace { .. } => None,
        }
    }
}

impl From<MigrationError> for MigrationPreflightError {
    fn from(error: MigrationError) -> Self {
        Self::Database(error)
    }
}

pub fn preflight(path: &Path) -> Result<(), MigrationPreflightError> {
    preflight_controlled(path, &MigrationControl::uncontrolled())
}

pub fn preflight_controlled(
    path: &Path,
    control: &MigrationControl,
) -> Result<(), MigrationPreflightError> {
    control.phase(MigrationPhase::CheckingSpace);
    control.check_cancelled()?;
    let available = available_space(
        path.parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or_else(|| Path::new(".")),
    )
    .map_err(MigrationPreflightError::Io)?;
    check_available_space(path, available, control)
}

pub(super) fn check_available_space(
    path: &Path,
    available: u64,
    control: &MigrationControl,
) -> Result<(), MigrationPreflightError> {
    let existing = read_only_existing(path)?;
    if let Some(connection) = &existing {
        if history::inspect(connection)? == history::State::Current {
            return Ok(());
        }
    }
    let wal_bytes = file_size(&wal_path(path))?;
    let required = MINIMUM_SPACE.max(
        wal_bytes
            .saturating_mul(2)
            .saturating_add(MINIMUM_WAL_RESERVE),
    );
    if available < required {
        return Err(MigrationPreflightError::InsufficientSpace {
            required,
            available,
        });
    }

    if let Some(mut connection) = existing {
        control.phase(MigrationPhase::CheckingConversations);
        control.check_cancelled()?;
        control
            .install_interrupt_handler(&mut connection)
            .map_err(MigrationError::Database)?;
        let quick_check = connection
            .query_row("PRAGMA quick_check", [], |row| row.get::<_, String>(0))
            .map_err(MigrationError::Database)?;
        if quick_check != "ok" {
            return Err(MigrationPreflightError::Corrupt);
        }
    }
    Ok(())
}

/// Inspect an existing database without taking a write lock or migrating it.
pub fn requires_upgrade(path: &Path) -> Result<bool, MigrationPreflightError> {
    match read_only_existing(path)? {
        Some(connection) => Ok(history::inspect(&connection)? == history::State::Uninitialized),
        None => Ok(false),
    }
}

fn read_only_existing(path: &Path) -> Result<Option<Connection>, MigrationPreflightError> {
    if file_size(path)? == 0 {
        return Ok(None);
    }
    Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map(Some)
    .map_err(MigrationError::Database)
    .map_err(Into::into)
}

fn wal_path(path: &Path) -> PathBuf {
    let mut value = path.as_os_str().to_os_string();
    value.push("-wal");
    PathBuf::from(value)
}

fn file_size(path: &Path) -> Result<u64, MigrationPreflightError> {
    match path.metadata() {
        Ok(metadata) => Ok(metadata.len()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(0),
        Err(error) => Err(MigrationPreflightError::Io(error)),
    }
}

#[cfg(unix)]
fn available_space(path: &Path) -> Result<u64, std::io::Error> {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;

    let path = CString::new(path.as_os_str().as_bytes())
        .map_err(|_| std::io::Error::new(std::io::ErrorKind::InvalidInput, "invalid path"))?;
    let mut statistics = std::mem::MaybeUninit::<libc::statvfs>::uninit();
    let result = unsafe { libc::statvfs(path.as_ptr(), statistics.as_mut_ptr()) };
    if result != 0 {
        return Err(std::io::Error::last_os_error());
    }
    let statistics = unsafe { statistics.assume_init() };
    Ok(u64::from(statistics.f_bavail).saturating_mul(statistics.f_frsize))
}

#[cfg(windows)]
fn available_space(path: &Path) -> Result<u64, std::io::Error> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;

    let path: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    let mut available = 0_u64;
    let result = unsafe {
        GetDiskFreeSpaceExW(
            path.as_ptr(),
            &mut available,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        )
    };
    if result == 0 {
        Err(std::io::Error::last_os_error())
    } else {
        Ok(available)
    }
}

#[cfg(not(any(unix, windows)))]
fn available_space(_path: &Path) -> Result<u64, std::io::Error> {
    Ok(u64::MAX)
}
