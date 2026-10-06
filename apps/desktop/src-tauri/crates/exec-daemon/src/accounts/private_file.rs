//! Native-owned private persistence. Paths and credential contents never enter errors.
#[cfg(unix)]
mod acl;
#[cfg(unix)]
mod directory;
#[cfg(unix)]
mod unix;
#[cfg(not(unix))]
mod unsupported;

#[cfg(unix)]
pub use unix::{PrivateDirectory, PrivateLock};
#[cfg(not(unix))]
pub use unsupported::{PrivateDirectory, PrivateLock};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PrivateFileError {
    Invalid,
    Unavailable,
}

impl std::fmt::Display for PrivateFileError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(match self {
            Self::Invalid => "Private account storage failed validation.",
            Self::Unavailable => "Private account storage is unavailable.",
        })
    }
}

impl std::error::Error for PrivateFileError {}

impl From<PrivateFileError> for exec_domain::auth_session::AccountError {
    fn from(error: PrivateFileError) -> Self {
        match error {
            PrivateFileError::Invalid => Self::Invalid,
            PrivateFileError::Unavailable => Self::Unavailable,
        }
    }
}

#[cfg(all(test, target_os = "macos"))]
mod acl_tests;
#[cfg(all(test, unix))]
mod tests;
