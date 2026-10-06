use super::PrivateFileError;
use std::path::Path;
use std::time::Duration;
pub struct PrivateDirectory;
pub struct PrivateLock;
impl PrivateDirectory {
    pub fn open(_root: &Path) -> Result<Self, PrivateFileError> {
        Err(PrivateFileError::Unavailable)
    }
    pub fn read(&self, _name: &str, _maximum: usize) -> Result<Option<Vec<u8>>, PrivateFileError> {
        Err(PrivateFileError::Unavailable)
    }
    pub fn write(
        &self,
        _name: &str,
        _bytes: &[u8],
        _maximum: usize,
    ) -> Result<(), PrivateFileError> {
        Err(PrivateFileError::Unavailable)
    }
    pub fn delete(&self, _name: &str) -> Result<(), PrivateFileError> {
        Err(PrivateFileError::Unavailable)
    }
    pub fn reset_write(
        &self,
        _name: &str,
        _bytes: &[u8],
        _maximum: usize,
    ) -> Result<(), PrivateFileError> {
        Err(PrivateFileError::Unavailable)
    }
    pub fn reset_delete(&self, _name: &str) -> Result<(), PrivateFileError> {
        Err(PrivateFileError::Unavailable)
    }
    pub fn lock(&self, _name: &str, _timeout: Duration) -> Result<PrivateLock, PrivateFileError> {
        Err(PrivateFileError::Unavailable)
    }
}
