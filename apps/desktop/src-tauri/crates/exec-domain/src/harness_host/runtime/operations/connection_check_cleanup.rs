//! Own the test directory until the native session has acknowledged closure.
use std::path::PathBuf;
use std::sync::Arc;
use uuid::Uuid;

use super::super::super::{close_scoped_session, HarnessHostRuntime, ServiceError};

pub(crate) struct ScratchDirGuard(pub PathBuf, bool);

impl ScratchDirGuard {
    pub fn create() -> Result<Self, ServiceError> {
        let dir = std::env::temp_dir().join(format!("exec-agent-ping-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).map_err(|_| ServiceError::internal())?;
        Ok(Self(dir, true))
    }
}

impl Drop for ScratchDirGuard {
    fn drop(&mut self) {
        if self.1 {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
}

pub(crate) struct ScopedPingSessionGuard {
    pub runtime: Arc<HarnessHostRuntime>,
    pub user_id: String,
    pub session_id: String,
    pub armed: bool,
    pub scratch: Option<ScratchDirGuard>,
}

impl ScopedPingSessionGuard {
    pub async fn close(&mut self) -> bool {
        if close_scoped_session(self.runtime.clone(), &self.user_id, &self.session_id)
            .await
            .is_ok()
        {
            self.armed = false;
            self.scratch.take();
            return true;
        }
        false
    }
}

impl Drop for ScopedPingSessionGuard {
    fn drop(&mut self) {
        if !self.armed {
            return;
        }
        let mut scratch = self.scratch.take();
        // A cancelled reaper must preserve the cwd too. Removal is enabled only
        // after a successful close, never merely by dropping a task future.
        if let Some(scratch) = scratch.as_mut() {
            scratch.1 = false;
        }
        if let Ok(handle) = tokio::runtime::Handle::try_current() {
            let (runtime, user, session) = (
                self.runtime.clone(),
                self.user_id.clone(),
                self.session_id.clone(),
            );
            handle.spawn(async move {
                let closed = super::super::super::scoped_session_open::reap_scoped_session(
                    runtime, &user, &session,
                )
                .await;
                if closed {
                    if let Some(scratch) = scratch.as_mut() {
                        scratch.1 = true;
                    }
                } else {
                    eprintln!(
                        "[exec] agent verification cleanup could not confirm session closure"
                    );
                }
            });
        }
    }
}
