use super::*;

impl HarnessHostBridge {
    pub fn ready_info(&self) -> HostReady {
        self.shared
            .ready
            .get()
            .cloned()
            .expect("spawn only returns after ready")
    }

    pub fn counters(&self) -> BridgeCounters {
        self.shared.counters.lock().unwrap().clone()
    }

    pub fn transport_healthy(&self) -> bool {
        !self.shared.writer.is_unhealthy()
    }

    /// Send a request and wait for its correlated answer.
    ///
    /// Shutdown, interrupt, and approval answers take the reserved lane, because
    /// those are exactly the cases where waiting behind a backlog *is* the
    /// failure the user is complaining about.
    pub async fn request(&self, payload: HarnessRequest) -> Result<HarnessResponse, RequestError> {
        if *self.shared.shutting_down.lock().unwrap() {
            return Err(RequestError::Rejected);
        }
        if quarantinable_session_id(&payload).is_some_and(|session_id| {
            self.shared
                .quarantined_sessions
                .lock()
                .unwrap()
                .contains(session_id)
        }) {
            return Err(RequestError::Quarantined);
        }
        let reserved_turn = request_turn_owner(&payload)
            .map(|(session_id, exec_turn_id)| (session_id.to_owned(), exec_turn_id.to_owned()));
        if let Some((session_id, exec_turn_id)) = &reserved_turn {
            // The outbound request is the authority for ownership. Content may
            // legitimately arrive before the first durable event, so waiting
            // for an inbound event here creates an undocumented ordering trap.
            self.shared
                .active_turns
                .lock()
                .unwrap()
                .insert(session_id.clone(), exec_turn_id.clone());
        }
        let (sender, receiver) = oneshot::channel();
        // Allocation, waiter registration, and enqueue are one admission
        // transaction. A refused frame does not consume an id, so the receiver
        // can advance its contiguous deduplication floor without guessing that
        // a missing id will never arrive.
        let id = {
            let mut next = self.shared.next_request_id.lock().unwrap();
            let candidate = *next + 1;
            let id = format!("r{candidate}");
            self.shared
                .pending
                .lock()
                .unwrap()
                .insert(id.clone(), sender);
            let frame = host::request(id.clone(), payload);
            let outbound = OutboundFrame {
                line: encode(&frame),
                label: request_label(&frame),
            };
            let acceptance = if is_priority(&frame) {
                self.shared.writer.priority(outbound)
            } else {
                self.shared.writer.normal(outbound)
            };
            if acceptance == WriteAcceptance::Rejected {
                self.shared.pending.lock().unwrap().remove(&id);
                self.rollback_reserved_turn(reserved_turn.as_ref());
                return Err(RequestError::Rejected);
            }
            *next = candidate;
            id
        };

        match tokio::time::timeout(REQUEST_TIMEOUT, receiver).await {
            Ok(Ok(Ok(payload))) => Ok(payload),
            Ok(Ok(Err(failure))) => {
                self.rollback_reserved_turn(reserved_turn.as_ref());
                Err(RequestError::Failed(failure))
            }
            Ok(Err(_)) => {
                self.rollback_reserved_turn(reserved_turn.as_ref());
                Err(RequestError::Disconnected)
            }
            Err(_) => {
                // Stop waiting, and stop holding the slot: a late answer must be
                // dropped, not applied to whatever call reuses this id next.
                //
                // Turn ownership is deliberately NOT released here. We stopped
                // waiting; the native turn may still be running and streaming
                // content, and disowning it would make the bridge reject that
                // work as belonging to no active task.
                self.shared.pending.lock().unwrap().remove(&id);
                self.shared.counters.lock().unwrap().requests_timed_out += 1;
                Err(RequestError::TimedOut)
            }
        }
    }

    fn rollback_reserved_turn(&self, reservation: Option<&(String, String)>) {
        let Some((session_id, exec_turn_id)) = reservation else {
            return;
        };
        let mut active_turns = self.shared.active_turns.lock().unwrap();
        if active_turns.get(session_id) == Some(exec_turn_id) {
            active_turns.remove(session_id);
        }
    }

    /// A session that closed must not have its stale counter reject the first
    /// event of a later conversation that reuses the id.
    pub fn forget_session(&self, session_id: &str) {
        self.shared
            .sequences
            .lock()
            .unwrap()
            .forget_session(session_id);
        self.shared
            .quarantined_sessions
            .lock()
            .unwrap()
            .remove(session_id);
        self.shared.active_turns.lock().unwrap().remove(session_id);
        self.shared
            .binding_generations
            .lock()
            .unwrap()
            .remove(session_id);
    }

    /// Sessions admitted by this exact Host process and not quarantined.
    ///
    /// Durable conversation rows cannot answer this question after a restart:
    /// an idle row may outlive the process that owned it. Binding generations
    /// are installed only by a successful session-ready response in this Host
    /// epoch and are removed on close or bridge replacement, so they are the
    /// narrow authority for whether native work is still attached now.
    pub fn current_session_ids(&self) -> Vec<String> {
        self.shared.current_session_ids()
    }

    pub fn has_active_turns(&self) -> bool {
        !self.shared.active_turns.lock().unwrap().is_empty()
    }

    /// Ask every active native turn to stop when the shared store has made no
    /// progress for the bounded stall interval. Requests use the priority lane
    /// and remain session-scoped; one failed interrupt does not block the rest.
    pub async fn interrupt_active_sessions(&self) {
        let session_ids: Vec<_> = self
            .shared
            .active_turns
            .lock()
            .unwrap()
            .keys()
            .cloned()
            .collect();
        for session_id in session_ids {
            let _ = self
                .request(HarnessRequest::SessionInterruptRequest(
                    protocol::SessionInterruptRequest {
                        op: "session.interrupt".into(),
                        session_id,
                    },
                ))
                .await;
        }
    }

    /// Polite shutdown, then a hard kill. Bounded so app quit cannot hang.
    pub fn shutdown(&self) {
        {
            let mut shutting_down = self.shared.shutting_down.lock().unwrap();
            if *shutting_down {
                return;
            }
            *shutting_down = true;
        }
        self.shared.writer.priority(OutboundFrame {
            line: encode(&host::shutdown()),
            label: "shutdown",
        });
        self.shared.writer.begin_close();
        let drained = self.shared.writer.wait_closed(SHUTDOWN_GRACE);
        if let Some(mut child) = self.shared.child.lock().unwrap().take() {
            if drained {
                // Give the host a moment to exit on its own after draining, then
                // make sure. `try_wait` keeps this from blocking app quit.
                let deadline = Instant::now() + SHUTDOWN_GRACE;
                while Instant::now() < deadline {
                    if matches!(child.try_wait(), Ok(Some(_))) {
                        self.shared._tracked.lock().unwrap().take();
                        return;
                    }
                    std::thread::sleep(Duration::from_millis(25));
                }
            }
            kill_tree(&mut child);
        }
        self.shared._tracked.lock().unwrap().take();
    }
}

impl Drop for HarnessHostBridge {
    fn drop(&mut self) {
        self.shutdown();
    }
}
