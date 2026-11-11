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
        !self.shared.terminal.load(Ordering::Acquire) && !self.shared.writer.is_unhealthy()
    }

    /// Send a request and wait for its correlated answer.
    ///
    /// Shutdown, interrupt, and approval answers take the reserved lane, because
    /// those are exactly the cases where waiting behind a backlog *is* the
    /// failure the user is complaining about.
    pub async fn request(&self, payload: HarnessRequest) -> Result<HarnessResponse, RequestError> {
        self.shared.request(payload).await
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
        self.shared.durable_ready.lock().unwrap().remove(session_id);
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

    /// [`Self::current_session_ids`] plus quarantined bindings: what core's cap counts.
    pub fn physical_session_ids(&self) -> Vec<String> {
        self.shared.physical_session_ids()
    }

    pub fn has_active_turns(&self) -> bool {
        !self.shared.active_turns.lock().unwrap().is_empty()
    }

    /// Check the precise session a passive lifecycle sweep intends to retire.
    /// A process-wide boolean cannot safely make that decision when several
    /// conversations share one Host epoch.
    pub fn has_active_turn(&self, session_id: &str) -> bool {
        self.shared
            .active_turns
            .lock()
            .unwrap()
            .contains_key(session_id)
    }

    /// Every conversation the Host is running a turn for right now.
    pub fn active_turn_session_ids(&self) -> Vec<String> {
        self.shared
            .active_turns
            .lock()
            .unwrap()
            .keys()
            .cloned()
            .collect()
    }

    /// What the Host's own terminal turn event does, for tests that script a finished turn.
    #[cfg(test)]
    pub(crate) fn end_turn_for_test(&self, session_id: &str) {
        self.shared.active_turns.lock().unwrap().remove(session_id);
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
        self.shared.fail_all_pending(HarnessFailure {
            code: protocol::HarnessFailureCode::InternalError,
            message: "The coding agent has stopped.".into(),
            retryable: true,
        });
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
                        self.shared.stop.mark_process_reaped();
                        self.shared._tracked.lock().unwrap().take();
                        return;
                    }
                    std::thread::sleep(Duration::from_millis(25));
                }
            }
            if kill_tree(&mut child) {
                self.shared.stop.mark_process_reaped();
            }
        }
        self.shared._tracked.lock().unwrap().take();
    }
}

impl Drop for HarnessHostBridge {
    fn drop(&mut self) {
        self.shutdown();
    }
}

impl Shared {
    pub async fn request(&self, payload: HarnessRequest) -> Result<HarnessResponse, RequestError> {
        if self.terminal.load(Ordering::Acquire) {
            return Err(RequestError::Disconnected);
        }
        if *self.shutting_down.lock().unwrap() {
            return Err(RequestError::Rejected);
        }
        if quarantinable_session_id(&payload).is_some_and(|session_id| {
            self.quarantined_sessions
                .lock()
                .unwrap()
                .contains(session_id)
        }) {
            return Err(RequestError::Quarantined);
        }
        let reserved_turn = request_turn_owner(&payload)
            .map(|(session_id, exec_turn_id)| (session_id.to_owned(), exec_turn_id.to_owned()));
        let (sender, receiver) = oneshot::channel();
        let id = {
            let mut next = self.next_request_id.lock().unwrap();
            // Admission and terminal draining share this fence. A request may
            // have passed the first check just before the reader saw EOF.
            if self.terminal.load(Ordering::Acquire) {
                return Err(RequestError::Disconnected);
            }
            if let Some((session_id, exec_turn_id)) = &reserved_turn {
                self.active_turns
                    .lock()
                    .unwrap()
                    .insert(session_id.clone(), exec_turn_id.clone());
            }
            let candidate = *next + 1;
            let id = format!("r{candidate}");
            self.pending.lock().unwrap().insert(id.clone(), sender);
            let frame = host::request(id.clone(), payload);
            let outbound = OutboundFrame {
                line: encode(&frame),
                label: request_label(&frame),
            };
            let acceptance = if is_priority(&frame) {
                self.writer.priority(outbound)
            } else {
                self.writer.normal(outbound)
            };
            if acceptance == WriteAcceptance::Rejected {
                self.pending.lock().unwrap().remove(&id);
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
                self.pending.lock().unwrap().remove(&id);
                self.counters.lock().unwrap().requests_timed_out += 1;
                Err(RequestError::TimedOut)
            }
        }
    }

    fn rollback_reserved_turn(&self, reservation: Option<&(String, String)>) {
        let Some((session_id, exec_turn_id)) = reservation else {
            return;
        };
        let mut active_turns = self.active_turns.lock().unwrap();
        if active_turns.get(session_id) == Some(exec_turn_id) {
            active_turns.remove(session_id);
        }
    }
}
