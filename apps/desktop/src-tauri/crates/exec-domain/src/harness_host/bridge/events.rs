use super::*;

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
            eprintln!(
                "[harness-host] event stream refused for {}: {rejection}",
                envelope.session_id.as_deref().unwrap_or("host")
            );
            let Some(session_id) = envelope.session_id.as_deref() else {
                return self.fail_epoch("host_sequence_fault");
            };
            return self.quarantine_session(
                session_id,
                envelope.exec_turn_id.as_deref(),
                match rejection {
                    super::protocol::SequenceRejection::Gap { .. } => "event_sequence_gap",
                    super::protocol::SequenceRejection::Replay { .. } => "event_sequence_replay",
                    super::protocol::SequenceRejection::NotPositive { .. } => {
                        "event_sequence_non_positive"
                    }
                },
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
            }) => self.quarantine_session(&session_id, exec_turn_id.as_deref(), category),
            Err(ObserveError::StoreFault { category }) => self.fail_epoch(category),
        }
    }

    pub(super) fn quarantine_session(
        &self,
        session_id: &str,
        exec_turn_id: Option<&str>,
        category: &'static str,
    ) -> bool {
        if let Err(ObserveError::StoreFault { category }) =
            self.observer.quarantine(session_id, exec_turn_id, category)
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
            kill_tree(&mut child);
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
                Some((session_id, generation, exec_turn_id))
            });
        let Some((session_id, generation, exec_turn_id)) = attribution else {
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
        )
    }

    pub(super) fn observe_binding_generation(&self, session_id: &str, generation: i64) {
        let mut generations = self.binding_generations.lock().unwrap();
        let current = generations.get(session_id).copied();
        if current.is_some_and(|value| generation <= value) {
            return;
        }
        generations.insert(session_id.to_owned(), generation);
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
    pub(super) fn fail_all_pending(&self, failure: HarnessFailure) {
        let waiters: Vec<_> = self.pending.lock().unwrap().drain().collect();
        if !waiters.is_empty() {
            let mut counters = self.counters.lock().unwrap();
            counters.disconnects_with_pending_requests += 1;
            counters.requests_failed_by_disconnect += waiters.len() as u64;
        }
        for (_, waiter) in waiters {
            let _ = waiter.send(Err(failure.clone()));
        }
    }
}
