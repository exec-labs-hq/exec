use super::*;
use crate::harness_host::runtime::SessionFaultScope;

impl Shared {
    pub(super) fn publish(&self, envelope: HarnessEventEnvelope) -> bool {
        if let Some(session_id) = envelope.session_id.as_ref() {
            let Some(generation) = envelope.binding_generation else {
                self.reject("session event has no binding generation".into());
                return true;
            };
            let expected = self
                .binding_generations
                .lock()
                .unwrap()
                .get(session_id)
                .copied();
            // Only a `session.ready` reply to a request this process actually made
            // may establish a binding. An inbound event must never do so, or a
            // confused host could resurrect a conversation the desktop fenced off.
            if expected != Some(generation) {
                self.reject(if expected.is_some_and(|value| generation < value) {
                    "event from stale binding generation".into()
                } else {
                    "event from unobserved binding generation".into()
                });
                return true;
            }
        }
        if envelope.session_id.as_ref().is_some_and(|session_id| {
            self.quarantined_sessions
                .lock()
                .unwrap()
                .contains(session_id)
        }) {
            self.reject("event for quarantined session".into());
            return true;
        }
        let sequence_result = self.sequences.lock().unwrap().accept(&envelope);
        if let Err(rejection) = sequence_result {
            // The counters are the only evidence for why a stream was refused, and
            // they carry no user content, so they belong in the diagnostic.
            let session = envelope.session_id.as_deref().unwrap_or("host");
            tracing::warn!(target: "harness-host", session_id = session, rejection = %rejection, "event stream refused");
            let Some(session_id) = envelope.session_id.as_deref() else {
                return self.fail_epoch("host_sequence_fault");
            };
            let (category, detail) = match rejection {
                super::protocol::SequenceRejection::Gap { expected, received } => (
                    "event_sequence_gap",
                    format!("expected:{expected},received:{received}"),
                ),
                super::protocol::SequenceRejection::Replay { expected, received } => (
                    "event_sequence_replay",
                    format!("expected:{expected},received:{received}"),
                ),
                super::protocol::SequenceRejection::NotPositive { received } => (
                    "event_sequence_non_positive",
                    format!("received:{received}"),
                ),
            };
            return self.quarantine_session(
                session_id,
                envelope.exec_turn_id.as_deref(),
                category,
                Some(&envelope.event_id),
                Some(&detail),
            );
        }
        match self.observer.observe(envelope.clone()) {
            Ok(()) => {
                self.counters.lock().unwrap().events_accepted += 1;
                self.track_active_turn(&envelope);
                true
            }
            Err(ObserveError::SessionFault {
                session_id,
                exec_turn_id,
                category,
                event_id,
                detail,
                scope,
            }) => match scope {
                // Ownership is wrong: the whole conversation is untrustworthy.
                SessionFaultScope::Fatal => self.quarantine_session(
                    &session_id,
                    exec_turn_id.as_deref(),
                    category,
                    event_id.as_deref(),
                    detail.as_deref(),
                ),
                // The event can never be stored as-is; no re-sync can help.
                SessionFaultScope::PermanentTurnLocal => self.fail_turn(
                    &session_id,
                    exec_turn_id.as_deref(),
                    category,
                    event_id.as_deref(),
                    detail.as_deref(),
                ),
                // Recoverable: attempt one bounded native re-sync, then contain.
                SessionFaultScope::RecoverableTurnLocal => {
                    if let Some(turn_id) = exec_turn_id.as_deref() {
                        match self.observer.begin_reconcile_turn(&session_id, turn_id) {
                            Ok(true) => {
                                self.dispatch_turn_reconciliation(
                                    &session_id,
                                    turn_id,
                                    category,
                                    event_id.as_deref(),
                                    detail.as_deref(),
                                );
                                return true;
                            }
                            Ok(false) => {}
                            Err(ObserveError::StoreFault { category }) => {
                                return self.fail_epoch(category);
                            }
                            Err(_) => {}
                        }
                    }
                    self.fail_turn(
                        &session_id,
                        exec_turn_id.as_deref(),
                        category,
                        event_id.as_deref(),
                        detail.as_deref(),
                    )
                }
            },
            Err(ObserveError::StoreFault { category }) => self.fail_epoch(category),
        }
    }

    pub(super) fn dispatch_turn_reconciliation(
        &self,
        session_id: &str,
        exec_turn_id: &str,
        category: &'static str,
        event_id: Option<&str>,
        detail: Option<&str>,
    ) {
        let Some(shared) = self.self_ref.get().and_then(|w| w.upgrade()) else {
            let diagnostic = crate::store::ledger::QuarantineDiagnostic {
                category,
                event_id,
                detail,
            };
            let _ =
                self.observer
                    .finish_reconcile_turn(session_id, exec_turn_id, false, diagnostic);
            return;
        };
        let session_id = session_id.to_owned();
        let exec_turn_id = exec_turn_id.to_owned();
        let event_id = event_id.map(str::to_owned);
        let detail = detail.map(str::to_owned);
        tokio::spawn(async move {
            let request =
                HarnessRequest::SessionReconcileRequest(protocol::SessionReconcileRequest {
                    exec_turn_id: exec_turn_id.clone(),
                    native_turn_id: None,
                    op: "session.reconcile".into(),
                    reason: protocol::SessionReconcileRequestReason::MissingOutput,
                    session_id: session_id.clone(),
                });
            let succeeded = shared.request(request).await.is_ok();
            let diagnostic = crate::store::ledger::QuarantineDiagnostic {
                category,
                event_id: event_id.as_deref(),
                detail: detail.as_deref(),
            };
            if let Err(ObserveError::StoreFault { category }) = shared
                .observer
                .finish_reconcile_turn(&session_id, &exec_turn_id, succeeded, diagnostic)
            {
                shared.fail_epoch(category);
            }
        });
    }

    pub(super) fn fail_turn(
        &self,
        session_id: &str,
        exec_turn_id: Option<&str>,
        category: &'static str,
        event_id: Option<&str>,
        detail: Option<&str>,
    ) -> bool {
        let diagnostic = crate::store::ledger::QuarantineDiagnostic {
            category,
            event_id,
            detail,
        };
        if let Err(ObserveError::StoreFault { category }) =
            self.observer
                .fail_turn(session_id, exec_turn_id, diagnostic)
        {
            return self.fail_epoch(category);
        }
        self.reject(format!("turn failed: {category}"));
        true
    }

    pub(super) fn quarantine_session(
        &self,
        session_id: &str,
        exec_turn_id: Option<&str>,
        category: &'static str,
        event_id: Option<&str>,
        detail: Option<&str>,
    ) -> bool {
        let diagnostic = crate::store::ledger::QuarantineDiagnostic {
            category,
            event_id,
            detail,
        };
        if let Err(ObserveError::StoreFault { category }) =
            self.observer
                .quarantine(session_id, exec_turn_id, diagnostic)
        {
            return self.fail_epoch(category);
        }
        self.quarantined_sessions
            .lock()
            .unwrap()
            .insert(session_id.to_owned());
        if let Some(exec_turn_id) = exec_turn_id {
            self.active_turns
                .lock()
                .unwrap()
                .insert(session_id.to_owned(), exec_turn_id.to_owned());
        }
        self.reject(format!("session quarantined: {category}"));
        self.enqueue_session_shutdown(session_id);
        true
    }

    pub(super) fn fail_epoch(&self, category: &'static str) -> bool {
        if !self.fail_all_pending(HarnessFailure {
            code: protocol::HarnessFailureCode::InternalError,
            message: "Exec lost its connection to the coding agent.".into(),
            retryable: true,
        }) {
            return false;
        }
        self.reject(format!("host epoch fault: {category}"));
        let active_turns = self
            .active_turns
            .lock()
            .unwrap()
            .iter()
            .map(|(session, turn)| (session.clone(), turn.clone()))
            .collect();
        self.observer.epoch_failed(active_turns, category);
        if let Some(mut child) = self.child.lock().unwrap().take() {
            if kill_tree(&mut child) {
                self.stop.mark_process_reaped();
            }
        }
        false
    }

    pub(super) fn handle_decode_fault(&self, line: &str, reason: String) -> bool {
        let attribution = serde_json::from_str::<serde_json::Value>(line)
            .ok()
            .filter(|value| value.get("t").and_then(serde_json::Value::as_str) == Some("event"))
            .and_then(|value| value.get("envelope").cloned())
            .and_then(|envelope| {
                let session_id = envelope.get("sessionId")?.as_str()?.to_owned();
                let generation = envelope.get("bindingGeneration")?.as_i64()?;
                let exec_turn_id = envelope
                    .get("execTurnId")
                    .and_then(serde_json::Value::as_str)
                    .map(str::to_owned);
                let event_id = envelope
                    .get("eventId")
                    .and_then(serde_json::Value::as_str)
                    .map(str::to_owned);
                Some((session_id, generation, exec_turn_id, event_id))
            });
        let Some((session_id, generation, exec_turn_id, event_id)) = attribution else {
            self.reject(reason);
            return self.fail_epoch("unattributable_frame");
        };
        let expected = self
            .binding_generations
            .lock()
            .unwrap()
            .get(&session_id)
            .copied();
        if expected.is_some_and(|current| generation < current) {
            self.reject("malformed event from stale binding generation".into());
            return true;
        }
        self.reject(reason);
        self.quarantine_session(
            &session_id,
            exec_turn_id.as_deref(),
            "event_semantic_validation",
            event_id.as_deref(),
            None,
        )
    }

    pub(super) fn observe_binding_generation(&self, session_id: &str, generation: i64) {
        let mut generations = self.binding_generations.lock().unwrap();
        let current = generations.get(session_id).copied();
        if current.is_some_and(|value| generation <= value) {
            return;
        }
        generations.insert(session_id.to_owned(), generation);
        self.durable_ready.lock().unwrap().remove(session_id);
        drop(generations);
        self.quarantined_sessions.lock().unwrap().remove(session_id);
        self.sequences.lock().unwrap().forget_session(session_id);
        self.active_turns.lock().unwrap().remove(session_id);
    }

    pub(super) fn track_active_turn(&self, envelope: &HarnessEventEnvelope) {
        let (Some(session_id), Some(exec_turn_id)) =
            (envelope.session_id.as_ref(), envelope.exec_turn_id.as_ref())
        else {
            return;
        };
        let terminal = matches!(
            &envelope.event,
            protocol::HarnessEvent::TurnEvent(event)
                if event.status != protocol::TurnEventStatus::Started
        );
        if terminal {
            self.active_turns.lock().unwrap().remove(session_id);
        } else {
            self.active_turns
                .lock()
                .unwrap()
                .insert(session_id.clone(), exec_turn_id.clone());
        }
    }

    pub(super) fn enqueue_session_shutdown(&self, session_id: &str) {
        for request in [
            HarnessRequest::SessionInterruptRequest(protocol::SessionInterruptRequest {
                op: "session.interrupt".into(),
                session_id: session_id.to_owned(),
            }),
            HarnessRequest::SessionCloseRequest(protocol::SessionCloseRequest {
                op: "session.close".into(),
                session_id: session_id.to_owned(),
            }),
        ] {
            let mut next = self.next_request_id.lock().unwrap();
            let candidate = *next + 1;
            let frame = host::request(format!("r{candidate}"), request);
            let acceptance = self.writer.priority(OutboundFrame {
                line: encode(&frame),
                label: request_label(&frame),
            });
            if acceptance != WriteAcceptance::Rejected {
                *next = candidate;
            }
        }
    }

    pub(super) fn reject(&self, reason: String) {
        self.counters.lock().unwrap().frames_rejected += 1;
        self.observer.reject(reason);
    }

    /// Settle every caller still waiting, because the epoch that owed them a
    /// response is gone. Silence here would leave each one waiting for its full
    /// deadline for an answer that can never arrive.
    pub(super) fn fail_all_pending(&self, failure: HarnessFailure) -> bool {
        let (newly_terminal, waiters): (_, Vec<_>) = {
            let _admission = self.next_request_id.lock().unwrap();
            let newly_terminal = !self.terminal.swap(true, Ordering::AcqRel);
            let waiters = self.pending.lock().unwrap().drain().collect();
            (newly_terminal, waiters)
        };
        if !waiters.is_empty() {
            let mut counters = self.counters.lock().unwrap();
            counters.disconnects_with_pending_requests += 1;
            counters.requests_failed_by_disconnect += waiters.len() as u64;
        }
        for (_, waiter) in waiters {
            let _ = waiter.send(Err(failure.clone()));
        }
        newly_terminal
    }
}
