//! Native event observation and durable transcript projection.

use super::canvas_admission::flip_canvas_closing;
use super::*;
use crate::store::ledger::QuarantineDiagnostic;

pub(crate) struct RuntimeEventObserver {
    pub(super) events: Arc<dyn EventSink>,
    pub(super) store: Arc<Store>,
    pub(super) commit_health: Arc<CommitHealthMonitor>,
    pub(super) artifacts: Arc<ArtifactStore>,
    pub(super) artifact_recovery_complete: Arc<Mutex<bool>>,
    pub(super) artifact_recovery_gate: Arc<Mutex<()>>,
    pub(super) user_id: String,
    pub(super) diagnostics: Arc<TranscriptDiagnosticCounters>,
    pub(super) scoped_sessions: Arc<Mutex<HashMap<String, ScopedSessionOwnership>>>,
    pub(super) scoped_session_watchers:
        Arc<Mutex<HashMap<String, UnboundedSender<ScopedSessionSignal>>>>,
    pub(super) scoped_session_failures: Arc<Mutex<HashMap<String, protocol::HarnessFailure>>>,
    pub(super) retired_scoped_sessions: Arc<Mutex<VecDeque<String>>>,
    pub(super) background_liveness: Arc<BackgroundLiveness>,
    pub(super) canvas_mcp: Arc<dyn CanvasMcpCapabilityPort>,
}

impl RuntimeEventObserver {
    /// Hand one review session's turn outcome to its native watcher.
    ///
    /// The send is unbounded and non-blocking, and a closed receiver is not an
    /// error: the coordinator stops listening as soon as its run settles, and a
    /// late event from a session being closed must not stall the event loop or
    /// log noise. Returns whether this event belonged to a review session, so
    /// the caller knows to stop before the ledger and the renderer.
    fn route_review_signal(&self, envelope: &HarnessEventEnvelope) -> bool {
        let Some(session_id) = envelope.session_id.as_deref() else {
            return false;
        };
        let watchers = self
            .scoped_session_watchers
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let Some(watcher) = watchers.get(session_id) else {
            // A closed review session still belongs to review. Its late events
            // are dropped here rather than falling through to a ledger that has
            // no conversation for them, which would quarantine a session that
            // finished normally and report a failure to the person.
            return self
                .retired_scoped_sessions
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
                .iter()
                .any(|retired| retired == session_id);
        };
        let signal = match &envelope.event {
            protocol::HarnessEvent::ApprovalRequestEvent(_)
            | protocol::HarnessEvent::QuestionEvent(_) => Some(ScopedSessionSignal::NeedsAttention),
            protocol::HarnessEvent::SessionErrorEvent(err) => {
                if let Ok(mut failures) = self.scoped_session_failures.lock() {
                    failures.insert(session_id.to_owned(), err.failure.clone());
                }
                Some(ScopedSessionSignal::TurnFailed)
            }
            protocol::HarnessEvent::TurnEvent(turn) => match turn.status {
                protocol::TurnEventStatus::Started => None,
                protocol::TurnEventStatus::Completed => Some(ScopedSessionSignal::TurnCompleted),
                _ => Some(ScopedSessionSignal::TurnFailed),
            },
            _ => None,
        };
        if let Some(signal) = signal {
            let _ = watcher.send(signal);
        }
        true
    }
}

impl EventObserver for RuntimeEventObserver {
    fn observe(&self, mut envelope: HarnessEventEnvelope) -> Result<(), ObserveError> {
        self.diagnostics.observed();
        // A review session has no transcript, no renderer listener, and no
        // ledger row. Routing it first is what keeps review activity out of a
        // person's conversation history entirely.
        if self.route_review_signal(&envelope) {
            return Ok(());
        }
        if let Some(conversation_id) = envelope.session_id.as_deref() {
            let mut sessions = self
                .scoped_sessions
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let owner = sessions
                .get_mut(conversation_id)
                .filter(|owner| owner.user_id == self.user_id);
            let is_scoped_session = owner.is_some();
            // A turn that ended or a session error ends a Canvas grant. The flip happens inside this
            // existing lock section; the revoke runs after the lock is released.
            let ends_canvas_grant = matches!(
                &envelope.event,
                protocol::HarnessEvent::SessionErrorEvent(_)
            ) || matches!(&envelope.event,
                protocol::HarnessEvent::TurnEvent(turn) if turn.status != protocol::TurnEventStatus::Started);
            let mut revoked = None;
            let invalid_decision = owner.is_some_and(|owner| {
                if ends_canvas_grant {
                    revoked = flip_canvas_closing(owner, conversation_id);
                }
                document_decisions::record_decision_event(owner, &envelope.event).is_err()
            });
            drop(sessions);
            if revoked.is_some() {
                self.canvas_mcp.revoke_session(conversation_id);
            }
            if is_scoped_session {
                if invalid_decision {
                    envelope.event = serde_json::from_value(serde_json::json!({
                        "kind": "error", "failure": {
                            "code": "invalid_request", "message": "This agent requested too many decisions.", "retryable": false
                        }
                    })).map_err(|_| ObserveError::StoreFault { category: "invalid_document_decision" })?;
                }
                crate::event_sink::emit(
                    self.events.as_ref(),
                    EventScope::Everyone,
                    HARNESS_EVENT,
                    envelope,
                );
                return Ok(());
            }
            let subagent_runtime = envelope
                .runtime
                .as_ref()
                .filter(|runtime| is_subagent_task_runtime(runtime));
            let commit = self.commit_health.begin();
            let persisted = match subagent_runtime {
                Some(runtime) => self.store.append_harness_subagent_task(
                    conversation_id,
                    runtime,
                    chrono::Utc::now().timestamp(),
                ),
                None => self
                    .store
                    .append_harness_event(
                        conversation_id,
                        &envelope,
                        chrono::Utc::now().timestamp(),
                    )
                    .map(|()| true),
            };
            let persisted = match persisted {
                Ok(applied) => applied,
                Err(error) => {
                    self.diagnostics.persistence_failed();
                    let reason = error.diagnostic_reason();
                    tracing::warn!(target: "harness-host", session_id = conversation_id, reason, "event persistence refused");
                    let Some(scope) = classify_session_persistence_fault(&error) else {
                        return Err(ObserveError::StoreFault {
                            category: "store_unavailable",
                        });
                    };
                    return Err(ObserveError::SessionFault {
                        session_id: conversation_id.to_owned(),
                        exec_turn_id: envelope.exec_turn_id,
                        category: "event_persistence",
                        event_id: Some(envelope.event_id),
                        scope,
                        // The ledger's own reason is what distinguishes a too-large
                        // event from a mis-ordered one - the exact answer that was
                        // previously lost. It is content-free by construction.
                        detail: Some(error.diagnostic_reason()),
                    });
                }
            };
            commit.complete();
            if subagent_runtime.is_some() && !persisted {
                // Capacity-refused and replayed terminal task frames have no
                // durable projection, so never expose them to the renderer.
                return Ok(());
            }
            self.diagnostics.committed();
            // These two events are what move a conversation between working, idle and failed.
            if matches!(
                &envelope.event,
                protocol::HarnessEvent::PhaseChangedEvent(_)
                    | protocol::HarnessEvent::SessionErrorEvent(_)
            ) {
                crate::orchestration::events::notify_agent_state_changed(
                    &self.store,
                    self.events.as_ref(),
                    conversation_id,
                );
            }
            if let (Some(runtime), true) = (subagent_runtime, persisted) {
                self.record_background_liveness(conversation_id, runtime);
            }
        }
        crate::event_sink::emit(
            self.events.as_ref(),
            EventScope::Everyone,
            HARNESS_EVENT,
            envelope,
        );
        Ok(())
    }

    fn reject(&self, reason: String) {
        self.diagnostics.rejected();
        tracing::warn!(target: "harness-host", reason = %reason, "ignored an invalid native event");
    }

    fn quarantine(
        &self,
        session_id: &str,
        exec_turn_id: Option<&str>,
        diagnostic: QuarantineDiagnostic<'_>,
    ) -> Result<(), ObserveError> {
        self.diagnostics.quarantined();
        self.store
            .quarantine_host_conversation(
                session_id,
                exec_turn_id,
                diagnostic,
                chrono::Utc::now().timestamp(),
            )
            .map_err(|_| ObserveError::StoreFault {
                category: "store_unavailable",
            })?;
        emit_persistence_failure(
            self.events.as_ref(),
            session_id,
            exec_turn_id.map(str::to_owned),
            diagnostic.category,
            "session",
        );
        Ok(())
    }

    fn fail_turn(
        &self,
        session_id: &str,
        exec_turn_id: Option<&str>,
        diagnostic: QuarantineDiagnostic<'_>,
    ) -> Result<(), ObserveError> {
        self.diagnostics.persistence_failed();
        self.store
            .fail_host_turn(
                session_id,
                exec_turn_id,
                diagnostic,
                chrono::Utc::now().timestamp(),
            )
            .map_err(|_| ObserveError::StoreFault {
                category: "store_unavailable",
            })?;
        emit_persistence_failure(
            self.events.as_ref(),
            session_id,
            exec_turn_id.map(str::to_owned),
            diagnostic.category,
            "turn",
        );
        Ok(())
    }

    fn begin_reconcile_turn(
        &self,
        session_id: &str,
        exec_turn_id: &str,
    ) -> Result<bool, ObserveError> {
        match self
            .store
            .begin_native_reconciliation(&self.user_id, session_id, exec_turn_id)
        {
            Ok(_) => Ok(true),
            Err(crate::store::ledger::LedgerError::InvalidEvent(_)) => Ok(false),
            Err(crate::store::ledger::LedgerError::UnknownConversation) => Ok(false),
            Err(_) => Err(ObserveError::StoreFault {
                category: "store_unavailable",
            }),
        }
    }

    fn finish_reconcile_turn(
        &self,
        session_id: &str,
        exec_turn_id: &str,
        succeeded: bool,
        diagnostic: QuarantineDiagnostic<'_>,
    ) -> Result<(), ObserveError> {
        let finish_result = self
            .store
            .finish_native_reconciliation(exec_turn_id, succeeded);
        if !succeeded {
            self.diagnostics.persistence_failed();
            self.store
                .fail_host_turn(
                    session_id,
                    Some(exec_turn_id),
                    diagnostic,
                    chrono::Utc::now().timestamp(),
                )
                .map_err(|_| ObserveError::StoreFault {
                    category: "store_unavailable",
                })?;
            emit_persistence_failure(
                self.events.as_ref(),
                session_id,
                Some(exec_turn_id.to_owned()),
                diagnostic.category,
                "turn",
            );
        }
        finish_result.map_err(|_| ObserveError::StoreFault {
            category: "store_unavailable",
        })
    }

    fn disconnected(&self) {
        tracing::warn!(target: "harness-host", "process disconnected");
        let store = self.store.clone();
        let artifacts = self.artifacts.clone();
        let recovery_complete = self.artifact_recovery_complete.clone();
        let recovery_gate = self.artifact_recovery_gate.clone();
        if let Ok(mut complete) = recovery_complete.lock() {
            *complete = false;
        }
        let events = self.events.clone();
        // This callback runs on the owned reader thread. Its completion is the
        // fence that permits replacement, so recovery must not escape into a
        // delayed task that could later scan the replacement's new streams.
        let Ok(_guard) = recovery_gate.lock() else {
            return;
        };
        match artifacts.recover_interrupted(&store, false, chrono::Utc::now().timestamp()) {
            Ok(recovered) => {
                for conversation_id in recovered {
                    crate::event_sink::emit(
                        events.as_ref(),
                        EventScope::Everyone,
                        HARNESS_RESYNCHRONISE,
                        conversation_id,
                    );
                }
                if let Ok(mut complete) = recovery_complete.lock() {
                    *complete = true;
                }
            }
            Err(_) => {
                tracing::info!(target: "harness-host", "local output recovery is waiting for storage");
            }
        }
    }

    fn epoch_failed(&self, active_turns: Vec<(String, String)>, category: &'static str) {
        self.diagnostics.epoch_failed();
        for (conversation_id, exec_turn_id) in active_turns {
            emit_persistence_failure(
                self.events.as_ref(),
                &conversation_id,
                Some(exec_turn_id),
                category,
                "global",
            );
        }
    }

    fn content_request(
        &self,
        request: super::protocol::HarnessContentRequest,
    ) -> Result<super::protocol::HarnessContentResponse, super::protocol::HarnessFailure> {
        let result = match request {
            super::protocol::HarnessContentRequest::OpenRequest(request) => {
                self.open_content(request)
            }
            super::protocol::HarnessContentRequest::CloseRequest(request) => {
                self.close_content(request)
            }
            super::protocol::HarnessContentRequest::AbortRequest(request) => {
                self.abort_content(request)
            }
        };
        match &result {
            Ok(super::protocol::HarnessContentResponse::GrantResult(_)) => {
                self.diagnostics.artifact_opened();
            }
            Ok(super::protocol::HarnessContentResponse::FinalizedResult(finalized)) => {
                self.diagnostics
                    .artifact_finalized(finalized.byte_count.try_into().unwrap_or(0));
            }
            Err(_) => self.diagnostics.artifact_failed(),
        }
        result
    }
}

fn is_subagent_task_runtime(runtime: &protocol::HarnessRuntimeEvent) -> bool {
    matches!(
        runtime.type_,
        protocol::HarnessRuntimeEventType::TaskStarted
            | protocol::HarnessRuntimeEventType::TaskProgress
            | protocol::HarnessRuntimeEventType::TaskUpdated
            | protocol::HarnessRuntimeEventType::TaskCompleted
    )
}

impl RuntimeEventObserver {
    fn record_background_liveness(
        &self,
        conversation_id: &str,
        runtime: &protocol::HarnessRuntimeEvent,
    ) {
        let Some(task_id) = runtime.payload.task_id.as_deref() else {
            return;
        };
        let Some(status) = runtime.payload.task_status else {
            return;
        };
        self.background_liveness.record_committed_task(
            &self.user_id,
            conversation_id,
            task_id,
            status,
        );
    }
}
