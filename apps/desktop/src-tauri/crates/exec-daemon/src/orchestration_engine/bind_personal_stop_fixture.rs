//! Production native startup with a bounded barrier before its scripted reply.
use super::super::super::executor_harness::HarnessManagedExecutor;
use super::super::super::executor_managed::{ManagedExecutor, ManagedLaunchRequest};
use super::super::super::executor_select::ExecutorError;
use exec_domain::harness_host::runtime::HarnessRequestDiagnostics;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::Duration;

pub struct AdmissionBarrier {
    pub entered: mpsc::SyncSender<()>,
    pub released: Mutex<mpsc::Receiver<()>>,
    first: AtomicBool,
}

impl AdmissionBarrier {
    pub fn new() -> (Self, mpsc::Receiver<()>, mpsc::SyncSender<()>) {
        let (entered, seen) = mpsc::sync_channel(1);
        let (release, released) = mpsc::sync_channel(1);
        (
            Self {
                entered,
                released: Mutex::new(released),
                first: AtomicBool::new(true),
            },
            seen,
            release,
        )
    }
}

impl HarnessRequestDiagnostics for AdmissionBarrier {
    fn request_admitted(&self) {
        if self.first.swap(false, Ordering::SeqCst) {
            self.entered.send(()).unwrap();
            self.released
                .lock()
                .unwrap()
                .recv_timeout(Duration::from_secs(5))
                .unwrap();
        }
    }
}

pub struct NativeExecutor {
    pub real: Arc<HarnessManagedExecutor>,
    pub quiescent: AtomicBool,
}

impl ManagedExecutor for NativeExecutor {
    fn create_session(
        &self,
        request: &ManagedLaunchRequest,
        now: i64,
    ) -> Result<String, ExecutorError> {
        self.real.create_session(request, now)
    }
    fn bind_token(&self, cid: &str, token: Option<&str>) {
        self.real.bind_token(cid, token);
    }
    fn deliver_prompt(&self, cid: &str, text: &str, now: i64) -> Result<(), ExecutorError> {
        self.real.deliver_prompt(cid, text, now)
    }
    fn stop_session(&self, cid: &str, interrupt: bool) -> Result<(), ExecutorError> {
        self.real.stop_session(cid, interrupt)
    }
    fn is_quiescent(&self, _: &str) -> Result<bool, ExecutorError> {
        Ok(self.quiescent.load(Ordering::SeqCst))
    }
}
