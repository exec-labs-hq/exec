//! Immediate, bounded admission before artifact reads leave the webview callback.
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::Arc;

use tauri::http::{Response, StatusCode};
use tokio::sync::Semaphore;

use crate::artifacts::files::MAX_FILE_BYTES;

pub(super) const MAX_READS: usize = 8;
pub(super) const MAX_READ_BYTES: usize = 16 * 1024 * 1024;
pub(super) const MAX_REQUEST_BYTES: usize = 16 * 1024;

type ReadJob = Box<dyn FnOnce() + Send + 'static>;

pub(super) struct ReadAdmission {
    count: Arc<Semaphore>,
    bytes: Arc<Semaphore>,
}

impl Default for ReadAdmission {
    fn default() -> Self {
        Self {
            count: Arc::new(Semaphore::new(MAX_READS)),
            bytes: Arc::new(Semaphore::new(MAX_READ_BYTES)),
        }
    }
}

impl ReadAdmission {
    pub(super) fn dispatch(
        &self,
        request_bytes: usize,
        work: impl FnOnce() -> Response<Vec<u8>> + Send + 'static,
        respond: impl FnOnce(Response<Vec<u8>>) + Send + 'static,
        spawn: impl FnOnce(ReadJob),
    ) {
        if request_bytes > MAX_REQUEST_BYTES {
            return respond(super::respond::status(StatusCode::PAYLOAD_TOO_LARGE));
        }
        let Ok(count) = self.count.clone().try_acquire_owned() else {
            return respond(super::respond::status(StatusCode::SERVICE_UNAVAILABLE));
        };
        // Reserve the largest allowed file read plus the retained request, without touching disk
        // in the OS callback. Queued and running workers both retain their reservation.
        let reserved = (MAX_FILE_BYTES + request_bytes) as u32;
        let Ok(bytes) = self.bytes.clone().try_acquire_many_owned(reserved) else {
            return respond(super::respond::status(StatusCode::SERVICE_UNAVAILABLE));
        };
        spawn(Box::new(move || {
            let _capacity = (count, bytes);
            let response = catch_unwind(AssertUnwindSafe(work))
                .unwrap_or_else(|_| super::respond::status(StatusCode::INTERNAL_SERVER_ERROR));
            respond(response);
        }));
    }
}

#[cfg(test)]
#[path = "reads_tests.rs"]
mod tests;
