//! One bounded IO lane. A locked/stalled OS store cannot create unlimited workers.
use super::{persisted::RecordStore, Record};
use exec_domain::auth_session::AccountError;
use sha2::{Digest, Sha256};
use std::path::Path;
use std::sync::{mpsc, OnceLock};
use std::time::Duration;

const MAX_RECORD_BYTES: usize = 1024;
const WAIT: Duration = Duration::from_secs(2);
type Reply = mpsc::SyncSender<Result<Option<Record>, AccountError>>;
struct Job {
    key: String,
    write: Option<Record>,
    reply: Reply,
}
static LANE: OnceLock<Option<mpsc::SyncSender<Job>>> = OnceLock::new();

pub(super) struct KeychainRecords {
    key: String,
}
impl KeychainRecords {
    pub(super) fn new(root: &Path) -> Self {
        let root = root.canonicalize().unwrap_or_else(|_| root.to_owned());
        Self {
            key: format!(
                "active-account:{:x}",
                Sha256::digest(root.as_os_str().as_encoded_bytes())
            ),
        }
    }
    fn request(&self, write: Option<Record>) -> Result<Option<Record>, AccountError> {
        let lane = LANE
            .get_or_init(|| {
                let (tx, rx) = mpsc::sync_channel::<Job>(1);
                std::thread::Builder::new()
                    .name("exec-account-store".into())
                    .spawn(move || {
                        while let Ok(job) = rx.recv() {
                            let result = perform(&job.key, job.write);
                            let _ = job.reply.try_send(result);
                        }
                    })
                    .ok()
                    .map(|_| tx)
            })
            .as_ref()
            .ok_or(AccountError::Unavailable)?;
        let (reply, receive) = mpsc::sync_channel(1);
        lane.try_send(Job {
            key: self.key.clone(),
            write,
            reply,
        })
        .map_err(|_| AccountError::Unavailable)?;
        receive
            .recv_timeout(WAIT)
            .map_err(|_| AccountError::Unavailable)?
    }
}
impl RecordStore for KeychainRecords {
    fn read(&self) -> Result<Option<Record>, AccountError> {
        self.request(None)
    }
    fn write(&self, record: &Record) -> Result<(), AccountError> {
        self.request(Some(record.clone())).map(|_| ())
    }
}
fn perform(key: &str, write: Option<Record>) -> Result<Option<Record>, AccountError> {
    let entry = keyring::Entry::new("com.exec.app", key).map_err(|_| AccountError::Unavailable)?;
    if let Some(record) = write {
        let text = serde_json::to_string(&record).map_err(|_| AccountError::Invalid)?;
        entry
            .set_password(&text)
            .map_err(|_| AccountError::Unavailable)?;
        return Ok(Some(record));
    }
    match entry.get_password() {
        Ok(text) if text.len() <= MAX_RECORD_BYTES => serde_json::from_str(&text)
            .map(Some)
            .map_err(|_| AccountError::Invalid),
        Err(keyring::Error::NoEntry) => Ok(None),
        _ => Err(AccountError::Unavailable),
    }
}
