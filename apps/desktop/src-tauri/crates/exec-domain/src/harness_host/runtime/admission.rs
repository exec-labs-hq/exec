//! Thread and scoped-session admission ownership.

use super::*;

impl HarnessHostRuntime {
    pub fn has_active_scoped_sessions(&self) -> bool {
        self.scoped_sessions
            .lock()
            .map(|sessions| !sessions.is_empty())
            .unwrap_or(true)
    }

    pub fn has_active_turns(&self) -> bool {
        self.state
            .lock()
            .map(|state| match &*state {
                RuntimeState::Running { bridge, .. } => bridge.has_active_turns(),
                RuntimeState::Vacant | RuntimeState::Starting | RuntimeState::Retiring(_) => false,
            })
            .unwrap_or(true)
    }

    /// Start watching one scoped session's turn outcome.
    ///
    /// Registered before Host admission, like the scoped-session entry itself, so
    /// an event emitted during adapter startup is already routed rather than
    /// dropped as belonging to nobody.
    pub(crate) fn watch_scoped_session(
        &self,
        session_id: &str,
    ) -> UnboundedReceiver<ScopedSessionSignal> {
        let (sender, receiver) = unbounded_channel();
        self.scoped_session_watchers
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .insert(session_id.to_owned(), sender);
        receiver
    }

    /// Stop watching one scoped session, and remember that it was watched.
    ///
    /// Only a session this runtime actually watched is retired, so a session
    /// that was never watched does not quietly gain watched semantics.
    pub(crate) fn unwatch_scoped_session(&self, session_id: &str) {
        let watched = self
            .scoped_session_watchers
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .remove(session_id)
            .is_some();
        if let Ok(mut failures) = self.scoped_session_failures.lock() {
            failures.remove(session_id);
        }
        if !watched {
            return;
        }
        let mut retired = self
            .retired_scoped_sessions
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        retired.push_back(session_id.to_owned());
        while retired.len() > RETIRED_SCOPED_SESSIONS {
            retired.pop_front();
        }
    }

    pub(crate) fn take_scoped_session_failure(
        &self,
        session_id: &str,
    ) -> Option<super::protocol::HarnessFailure> {
        self.scoped_session_failures
            .lock()
            .ok()
            .and_then(|mut failures| failures.remove(session_id))
    }

    pub(crate) fn admission_gate(&self, user_id: &str, thread_id: &str) -> Arc<RwLock<()>> {
        let key = ThreadAdmissionKey {
            user_id: user_id.to_owned(),
            thread_id: thread_id.to_owned(),
        };
        let mut gates = self
            .admission_gates
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        gates.retain(|_, gate| gate.strong_count() > 0);
        if let Some(gate) = gates.get(&key).and_then(Weak::upgrade) {
            return gate;
        }
        let gate = Arc::new(RwLock::new(()));
        gates.insert(key, Arc::downgrade(&gate));
        gate
    }

    pub async fn admit_thread_execution(
        &self,
        user_id: &str,
        thread_id: &str,
    ) -> OwnedRwLockReadGuard<()> {
        self.admission_gate(user_id, thread_id).read_owned().await
    }

    pub async fn admit_thread_archive(
        &self,
        user_id: &str,
        thread_id: &str,
    ) -> OwnedRwLockWriteGuard<()> {
        self.admission_gate(user_id, thread_id).write_owned().await
    }

    pub fn try_admit_thread_archive(
        &self,
        user_id: &str,
        thread_id: &str,
    ) -> Option<OwnedRwLockWriteGuard<()>> {
        self.admission_gate(user_id, thread_id)
            .try_write_owned()
            .ok()
    }

    /// Serialize connection preparation for one exact durable conversation.
    /// Weak entries disappear once no request is waiting or preparing, keeping
    /// this registry bounded to live work.
    pub(crate) fn attachment_gate(
        &self,
        user_id: &str,
        conversation_id: &str,
    ) -> Arc<AsyncMutex<()>> {
        let key = ConversationAttachmentKey {
            user_id: user_id.to_owned(),
            conversation_id: conversation_id.to_owned(),
        };
        let mut gates = self
            .attachment_gates
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        gates.retain(|_, gate| gate.strong_count() > 0);
        if let Some(gate) = gates.get(&key).and_then(Weak::upgrade) {
            return gate;
        }
        let gate = Arc::new(AsyncMutex::new(()));
        gates.insert(key, Arc::downgrade(&gate));
        gate
    }

    /// Native lifecycle callers share the same admission as create and resume.
    pub async fn admit_conversation_attachment(
        &self,
        user_id: &str,
        conversation_id: &str,
    ) -> Result<tokio::sync::OwnedMutexGuard<()>, ServiceError> {
        tokio::time::timeout(
            deadlines::HARNESS_NATIVE_DEADLINE,
            self.attachment_gate(user_id, conversation_id).lock_owned(),
        )
        .await
        .map_err(|_| {
            ServiceError::new(
                HARNESS_TIMEOUT_CODE,
                "The coding agent is still stopping. Try again.",
                true,
            )
        })
    }

    /// Keep attachment-before-thread ordering within one existing deadline.
    pub async fn admit_initial_delivery(
        &self,
        user_id: &str,
        thread_id: &str,
        conversation_id: &str,
    ) -> Result<(tokio::sync::OwnedMutexGuard<()>, OwnedRwLockReadGuard<()>), ServiceError> {
        tokio::time::timeout(deadlines::HARNESS_NATIVE_DEADLINE, async {
            let attachment = self
                .attachment_gate(user_id, conversation_id)
                .lock_owned()
                .await;
            let thread = self.admit_thread_execution(user_id, thread_id).await;
            (attachment, thread)
        })
        .await
        .map_err(|_| {
            ServiceError::new(
                HARNESS_TIMEOUT_CODE,
                "The coding agent is still stopping. Try again.",
                true,
            )
        })
    }

    pub(crate) fn require_scoped_session(
        &self,
        user_id: &str,
        owner_id: &str,
        session_id: &str,
    ) -> Result<ScopedSessionOwnership, ServiceError> {
        self.scoped_sessions
            .lock()
            .map_err(|_| ServiceError::internal())?
            .get(session_id)
            .filter(|owner| {
                owner.user_id == user_id
                    && owner.owner_id == owner_id
                    && owner.kind != ScopedSessionKind::Canvas
            })
            .cloned()
            .ok_or_else(|| {
                ServiceError::new(
                    "scoped_session_unavailable",
                    "This scoped session is no longer available.",
                    false,
                )
            })
    }

    pub(crate) fn require_scoped_session_if_present(
        &self,
        user_id: &str,
        owner_id: &str,
        session_id: &str,
    ) -> Result<bool, ServiceError> {
        let sessions = self
            .scoped_sessions
            .lock()
            .map_err(|_| ServiceError::internal())?;
        let Some(owner) = sessions.get(session_id) else {
            return Ok(false);
        };
        if owner.user_id != user_id
            || owner.owner_id != owner_id
            || owner.kind == ScopedSessionKind::Canvas
        {
            return Err(ServiceError::new(
                "scoped_session_unavailable",
                "This scoped session is no longer available.",
                false,
            ));
        }
        Ok(true)
    }

    pub(crate) fn remove_scoped_session(&self, session_id: &str) {
        if let Ok(mut sessions) = self.scoped_sessions.lock() {
            sessions.remove(session_id);
        }
    }
}

impl crate::store::backup::BackupActivityProbe for HarnessHostRuntime {
    fn backup_is_safe(&self) -> bool {
        !self.has_active_scoped_sessions() && !self.has_active_turns()
    }
}
