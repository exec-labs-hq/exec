//! Thread and scoped-session admission ownership.

use super::*;

impl HarnessHostRuntime {
    pub fn has_active_plan_sessions(&self) -> bool {
        self.plan_sessions
            .lock()
            .map(|sessions| !sessions.is_empty())
            .unwrap_or(true)
    }

    pub fn has_active_turns(&self) -> bool {
        self.state
            .lock()
            .map(|state| match &*state {
                RuntimeState::Running { bridge, .. } => bridge.has_active_turns(),
                RuntimeState::Vacant | RuntimeState::Starting => false,
            })
            .unwrap_or(true)
    }

    /// Start watching one review session's turn outcome.
    ///
    /// Registered before Host admission, like the plan-session entry itself, so
    /// an event emitted during adapter startup is already routed rather than
    /// dropped as belonging to nobody.
    pub(crate) fn watch_review_session(
        &self,
        session_id: &str,
    ) -> UnboundedReceiver<ReviewSessionSignal> {
        let (sender, receiver) = unbounded_channel();
        self.review_watchers
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .insert(session_id.to_owned(), sender);
        receiver
    }

    /// Stop watching one review session, and remember that it was one.
    ///
    /// Only a session this runtime actually watched is retired, so an ordinary
    /// plan session closing here does not quietly acquire review semantics.
    pub(crate) fn unwatch_review_session(&self, session_id: &str) {
        let watched = self
            .review_watchers
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .remove(session_id)
            .is_some();
        if !watched {
            return;
        }
        let mut retired = self
            .retired_review_sessions
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        retired.push_back(session_id.to_owned());
        while retired.len() > RETIRED_REVIEW_SESSIONS {
            retired.pop_front();
        }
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

    pub(crate) fn require_plan_session(
        &self,
        user_id: &str,
        plan_id: &str,
        session_id: &str,
    ) -> Result<PlanSessionOwnership, ServiceError> {
        self.plan_sessions
            .lock()
            .map_err(|_| ServiceError::internal())?
            .get(session_id)
            .filter(|owner| owner.user_id == user_id && owner.plan_id == plan_id)
            .cloned()
            .ok_or_else(|| {
                ServiceError::new(
                    "plan_session_unavailable",
                    "This plan request is no longer available.",
                    false,
                )
            })
    }

    pub(crate) fn require_plan_session_if_present(
        &self,
        user_id: &str,
        plan_id: &str,
        session_id: &str,
    ) -> Result<bool, ServiceError> {
        let sessions = self
            .plan_sessions
            .lock()
            .map_err(|_| ServiceError::internal())?;
        let Some(owner) = sessions.get(session_id) else {
            return Ok(false);
        };
        if owner.user_id != user_id || owner.plan_id != plan_id {
            return Err(ServiceError::new(
                "plan_session_unavailable",
                "This plan request is no longer available.",
                false,
            ));
        }
        Ok(true)
    }

    pub(crate) fn remove_plan_session(&self, session_id: &str) {
        if let Ok(mut sessions) = self.plan_sessions.lock() {
            sessions.remove(session_id);
        }
    }

    pub(crate) async fn audit_plan_session(&self, session_id: &str) {
        let ownership = self
            .plan_sessions
            .lock()
            .ok()
            .and_then(|sessions| sessions.get(session_id).cloned());
        let Some(PlanSessionOwnership {
            harness_id,
            repository_audit: Some(before),
            ..
        }) = ownership
        else {
            return;
        };
        match crate::git::repository_fingerprint(&before.path).await {
            Ok(after) if after == before.fingerprint => {}
            Ok(_) => {
                eprintln!(
                    "[plan-policy] repository fingerprint changed during a {harness_id} plan session; source attribution is unknown"
                );
            }
            Err(_) => {
                eprintln!(
                    "[plan-policy] repository fingerprint could not be verified after session {session_id}"
                );
            }
        }
    }
}

impl crate::store::backup::BackupActivityProbe for HarnessHostRuntime {
    fn backup_is_safe(&self) -> bool {
        !self.has_active_plan_sessions() && !self.has_active_turns()
    }
}
