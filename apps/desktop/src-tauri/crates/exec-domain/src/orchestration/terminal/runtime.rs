use std::sync::Arc;

use crate::harness_host::protocol::{
    HarnessRuntimeEvent, HarnessRuntimeEventPayload, HarnessRuntimeEventType,
};
use crate::store::Store;

/// Emits the generated runtime contract for a terminal worker without creating
/// a Harness Host session or attaching terminal output to a conversation.
pub(super) struct TerminalRuntimePublisher {
    store: Arc<Store>,
    worker_id: String,
    generation: i64,
    thread_id: String,
    harness_id: String,
    turn_id: String,
    started: bool,
    next_delta: u64,
}

impl TerminalRuntimePublisher {
    pub(super) fn new(
        store: Arc<Store>,
        worker_id: String,
        generation: i64,
        thread_id: String,
        harness_id: String,
    ) -> Self {
        let turn_id = format!("terminal:{worker_id}:{generation}");
        Self {
            store,
            worker_id,
            generation,
            thread_id,
            harness_id,
            turn_id,
            started: false,
            next_delta: 0,
        }
    }

    pub(super) fn started(&mut self, now_ms: i64) -> Result<bool, String> {
        if self.started {
            return Ok(false);
        }
        let changed = self.store.append_terminal_runtime_events(
            &self.worker_id,
            self.generation,
            &[self.event(
                "started",
                HarnessRuntimeEventType::TurnStarted,
                HarnessRuntimeEventPayload {
                    status: Some("started".into()),
                    ..Default::default()
                },
                now_ms,
            )],
        )?;
        self.started = changed;
        Ok(changed)
    }

    pub(super) fn output(&mut self, byte_count: usize, now_ms: i64) -> Result<bool, String> {
        if byte_count == 0 {
            return Ok(false);
        }
        self.next_delta = self.next_delta.saturating_add(1);
        let mut events = Vec::with_capacity(2);
        if !self.started {
            events.push(self.event(
                "started",
                HarnessRuntimeEventType::TurnStarted,
                HarnessRuntimeEventPayload {
                    status: Some("started".into()),
                    ..Default::default()
                },
                now_ms,
            ));
        }
        events.push(self.event(
            &format!("delta:{}", self.next_delta),
            HarnessRuntimeEventType::ContentDelta,
            HarnessRuntimeEventPayload {
                delta_length: Some(byte_count.try_into().unwrap_or(i64::MAX)),
                ..Default::default()
            },
            now_ms,
        ));
        let changed =
            self.store
                .append_terminal_runtime_events(&self.worker_id, self.generation, &events)?;
        self.started |= changed;
        Ok(changed)
    }

    pub(super) fn observe_exit(&mut self, code: Option<i32>, now_ms: i64) -> Result<bool, String> {
        self.store.append_terminal_runtime_events(
            &self.worker_id,
            self.generation,
            &[self.event(
                "terminal",
                if code == Some(0) {
                    HarnessRuntimeEventType::TurnAborted
                } else {
                    HarnessRuntimeEventType::RuntimeError
                },
                HarnessRuntimeEventPayload {
                    status: Some(
                        if code == Some(0) {
                            "interrupted"
                        } else {
                            "failed"
                        }
                        .into(),
                    ),
                    ..Default::default()
                },
                now_ms,
            )],
        )
    }

    pub(super) fn settle(
        &mut self,
        state: &str,
        failure_code: Option<&str>,
        fallback_summary: Option<&str>,
        now_ms: i64,
    ) -> Result<bool, String> {
        let (type_, status) = match state {
            "stopped" => (HarnessRuntimeEventType::TurnAborted, "interrupted"),
            "failed" => (HarnessRuntimeEventType::RuntimeError, "failed"),
            _ => return Err("terminal workers cannot claim task success".into()),
        };
        let mut events = Vec::with_capacity(2);
        if !self.started {
            events.push(self.event(
                "started",
                HarnessRuntimeEventType::TurnStarted,
                HarnessRuntimeEventPayload {
                    status: Some("started".into()),
                    ..Default::default()
                },
                now_ms,
            ));
        }
        events.push(self.event(
            "terminal",
            type_,
            HarnessRuntimeEventPayload {
                code: failure_code.map(str::to_owned),
                status: Some(status.into()),
                ..Default::default()
            },
            now_ms,
        ));
        let changed = self.store.settle_terminal_worker_attempt(
            &self.worker_id,
            self.generation,
            state,
            failure_code,
            fallback_summary,
            now_ms,
            &events,
        )?;
        self.started |= changed;
        Ok(changed)
    }

    fn event(
        &self,
        event_suffix: &str,
        type_: HarnessRuntimeEventType,
        payload: HarnessRuntimeEventPayload,
        now_ms: i64,
    ) -> HarnessRuntimeEvent {
        HarnessRuntimeEvent {
            created_at: now_ms,
            event_id: format!(
                "terminal:{}:{}:{event_suffix}",
                self.worker_id, self.generation
            ),
            harness_id: self.harness_id.clone(),
            item_id: None,
            payload,
            raw: None,
            request_id: None,
            thread_id: self.thread_id.clone(),
            turn_id: Some(self.turn_id.clone()),
            type_,
            v: 1,
        }
    }
}
