//! Ordered terminal output: coalescing, a bounded replay window, and sync points.
//!
//! One thread per terminal turns raw reads into events. Because it alone orders them, it can also
//! answer "where is the stream right now": a sync point lands between exactly the events emitted
//! before and after it, for every window that listens. That is what lets a second window pick a
//! terminal up without missing or repeating a byte.

use std::collections::VecDeque;
use std::sync::mpsc::{Receiver, RecvTimeoutError, SyncSender};
use std::sync::Arc;

use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Serialize;

use super::{COALESCE_WINDOW, MAX_EVENT_BYTES, OUTPUT_RING_BYTES};
use crate::{EventScope, EventSink};

/// Longest sync nonce accepted. It is echoed in an event, so it is bounded.
pub(crate) const MAX_SYNC_NONCE_BYTES: usize = 64;

/// What flows from a terminal's reader to its emitter.
pub(super) enum Output {
    Data(Vec<u8>),
    /// A point in the stream, answered with the replay window as it stands there.
    Sync {
        nonce: String,
        reply: SyncSender<ReplayWindow>,
    },
}

/// The most recent output and where it sits in the stream.
///
/// Offsets count every byte the terminal has emitted since it started, so two windows can agree on
/// a position without sharing anything else.
#[derive(Debug, Eq, PartialEq)]
pub(crate) struct ReplayWindow {
    pub start: u64,
    pub end: u64,
    pub bytes: Vec<u8>,
}

#[derive(Serialize)]
struct SyncEvent<'a> {
    nonce: &'a str,
    offset: u64,
}

/// A byte-capped window over the tail of the stream.
struct OutputRing {
    bytes: VecDeque<u8>,
    end: u64,
    cap: usize,
}

impl OutputRing {
    fn new(cap: usize) -> Self {
        Self {
            bytes: VecDeque::new(),
            end: 0,
            cap,
        }
    }

    fn push(&mut self, data: &[u8]) {
        self.end += data.len() as u64;
        // Only the last `cap` bytes can survive, so skip the rest before copying them in.
        let data = &data[data.len().saturating_sub(self.cap)..];
        let overflow = (self.bytes.len() + data.len()).saturating_sub(self.cap);
        self.bytes.drain(..overflow);
        self.bytes.extend(data);
    }

    fn window(&self) -> ReplayWindow {
        ReplayWindow {
            start: self.end - self.bytes.len() as u64,
            end: self.end,
            bytes: self.bytes.iter().copied().collect(),
        }
    }
}

struct Emitter {
    events: Arc<dyn EventSink>,
    scope: EventScope,
    data_event: String,
    sync_event: String,
    ring: OutputRing,
    pending: Vec<u8>,
}

impl Emitter {
    fn emit_data(&mut self, bytes: &[u8]) {
        self.ring.push(bytes);
        crate::event_sink::emit(
            self.events.as_ref(),
            self.scope.clone(),
            &self.data_event,
            STANDARD.encode(bytes),
        );
    }

    /// Emits what has been coalesced so far, in events no larger than the cap.
    fn flush(&mut self) {
        let pending = std::mem::take(&mut self.pending);
        for event in pending.chunks(MAX_EVENT_BYTES) {
            self.emit_data(event);
        }
    }

    fn accept(&mut self, chunk: &[u8]) {
        self.pending.extend_from_slice(chunk);
        while self.pending.len() >= MAX_EVENT_BYTES {
            let tail = self.pending.split_off(MAX_EVENT_BYTES);
            let head = std::mem::replace(&mut self.pending, tail);
            self.emit_data(&head);
        }
    }

    fn sync(&mut self, nonce: &str, reply: &SyncSender<ReplayWindow>) {
        self.flush();
        crate::event_sink::emit(
            self.events.as_ref(),
            self.scope.clone(),
            &self.sync_event,
            SyncEvent {
                nonce,
                offset: self.ring.end,
            },
        );
        let _ = reply.send(self.ring.window());
    }
}

/// Runs until every sender is gone, emitting the terminal's output and sync points in order.
pub(super) fn run_emitter(
    receiver: Receiver<Output>,
    events: Arc<dyn EventSink>,
    scope: EventScope,
    id: &str,
) {
    let mut emitter = Emitter {
        events,
        scope,
        data_event: format!("pty-data-{id}"),
        sync_event: format!("pty-sync-{id}"),
        ring: OutputRing::new(OUTPUT_RING_BYTES),
        pending: Vec::with_capacity(MAX_EVENT_BYTES),
    };
    loop {
        match receiver.recv_timeout(COALESCE_WINDOW) {
            Ok(Output::Data(chunk)) => emitter.accept(&chunk),
            Ok(Output::Sync { nonce, reply }) => emitter.sync(&nonce, &reply),
            Err(RecvTimeoutError::Timeout) => emitter.flush(),
            Err(RecvTimeoutError::Disconnected) => {
                emitter.flush();
                break;
            }
        }
    }
}

#[cfg(test)]
#[path = "output_tests.rs"]
mod tests;
