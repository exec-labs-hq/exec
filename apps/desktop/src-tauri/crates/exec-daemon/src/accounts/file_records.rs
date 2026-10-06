use super::{persisted::RecordStore, private_file::PrivateDirectory, Record};
use exec_domain::auth_session::AccountError;
use std::path::{Path, PathBuf};
const RECORD: &str = "active-account.json";
const MAX_BYTES: usize = 1024;
pub(super) struct FileRecords {
    root: PathBuf,
}
impl FileRecords {
    pub(super) fn new(root: &Path) -> Self {
        Self {
            root: root.to_owned(),
        }
    }
}
impl RecordStore for FileRecords {
    fn read(&self) -> Result<Option<Record>, AccountError> {
        let directory = PrivateDirectory::open(&self.root)?;
        directory
            .read(RECORD, MAX_BYTES)?
            .map(|bytes| serde_json::from_slice(&bytes).map_err(|_| AccountError::Invalid))
            .transpose()
    }
    fn write(&self, record: &Record) -> Result<(), AccountError> {
        let bytes = serde_json::to_vec(record).map_err(|_| AccountError::Invalid)?;
        PrivateDirectory::open(&self.root)?.write(RECORD, &bytes, MAX_BYTES)?;
        Ok(())
    }
    fn reset(&self, record: &Record) -> Result<(), AccountError> {
        let bytes = serde_json::to_vec(record).map_err(|_| AccountError::Invalid)?;
        PrivateDirectory::open(&self.root)?.reset_write(RECORD, &bytes, MAX_BYTES)?;
        Ok(())
    }
}
