use super::*;

impl Shared {
    /// Route one validated inbound frame.
    pub(super) fn accept(&self, frame: HarnessHostToHost) -> bool {
        match frame {
            HarnessHostToHost::ReadyMsg(_) | HarnessHostToHost::FatalMsg(_) => {
                // The handshake consumed these before the reader loop started. A
                // second one mid-stream is a protocol fault, not a state change.
                self.reject("unexpected handshake frame after ready".into());
                true
            }
            HarnessHostToHost::ResponseMsg(message) => {
                self.settle(message);
                true
            }
            HarnessHostToHost::EventMsg(message) => self.publish(message.envelope),
            HarnessHostToHost::ContentRequestMsg(message) => self.dispatch_content(message),
        }
    }

    pub(super) fn dispatch_content(&self, message: protocol::HarnessContentRequestMsg) -> bool {
        let (session_id, generation, exec_turn_id) = content_owner(&message.payload);
        let quarantined = self
            .quarantined_sessions
            .lock()
            .unwrap()
            .contains(session_id);
        let expected_generation = self
            .binding_generations
            .lock()
            .unwrap()
            .get(session_id)
            .copied();
        let expected_turn = self.active_turns.lock().unwrap().get(session_id).cloned();
        if quarantined
            || expected_generation != Some(generation)
            || expected_turn.as_deref() != Some(exec_turn_id)
        {
            let failure = HarnessFailure {
                code: protocol::HarnessFailureCode::InvalidRequest,
                message: "This local output no longer belongs to the active task.".into(),
                retryable: false,
            };
            let frame = host::content_response(message.id, Err(failure));
            return self.writer.priority(OutboundFrame {
                line: encode(&frame),
                label: "content.response",
            }) != WriteAcceptance::Rejected;
        }
        let job = ContentJob {
            id: message.id,
            request: message.payload,
        };
        let Err(job) = self.content_worker.submit(job) else {
            return true;
        };
        let failure = HarnessFailure {
            code: protocol::HarnessFailureCode::InternalError,
            message: "Local output is busy. Try again.".into(),
            retryable: true,
        };
        let frame = host::content_response(job.id, Err(failure));
        self.writer.priority(OutboundFrame {
            line: encode(&frame),
            label: "content.response",
        }) != WriteAcceptance::Rejected
    }

    pub(super) fn settle(&self, message: protocol::HarnessResponseMsg) {
        let waiter = { self.pending.lock().unwrap().remove(&message.id) };
        let Some(waiter) = waiter else {
            // A reply for a request we already gave up on, or one from before a
            // restart. A late successful create/resume owns a native resource,
            // so close that session instead of leaking it. Every other payload
            // is safe to drop; settling something else would not be.
            self.counters.lock().unwrap().responses_unmatched += 1;
            if message.ok {
                if let Some(HarnessResponse::SessionReadyResult(ready)) = &message.payload {
                    self.enqueue_session_shutdown(&ready.binding.session_id);
                }
            }
            return;
        };
        let outcome = if message.ok {
            match message.payload {
                Some(payload) => Ok(payload),
                None => Err(HarnessFailure {
                    code: protocol::HarnessFailureCode::InternalError,
                    message: "The coding agent returned an empty result.".into(),
                    retryable: true,
                }),
            }
        } else {
            Err(message.error.unwrap_or(HarnessFailure {
                code: protocol::HarnessFailureCode::InternalError,
                message: "The coding agent could not complete that request.".into(),
                retryable: true,
            }))
        };
        let ready_binding = match &outcome {
            Ok(HarnessResponse::SessionReadyResult(ready)) => Some((
                ready.binding.session_id.clone(),
                ready.binding.binding_generation,
            )),
            _ => None,
        };
        // A task can be cancelled after enqueue without taking the timeout path.
        // If its receiver is gone, reclaim a successfully created session here.
        if waiter.send(outcome).is_ok() {
            if let Some((session_id, generation)) = ready_binding {
                self.observe_binding_generation(&session_id, generation);
            }
        } else if let Some((session_id, _)) = ready_binding {
            self.enqueue_session_shutdown(&session_id);
        }
    }
}
