//! Paste off the worker. Only an accepted machine completion may enter history.

use std::sync::atomic::AtomicBool;
use std::sync::Arc;

use serde_json::json;
use tauri::{AppHandle, Emitter};

use super::{insert, Delivery, Effect, Event, Worker};
use crate::ipc;
use crate::voice_input::history::capture::DictationTake;

pub(super) struct Message {
    pub(super) event: Event,
    pub(super) recording: Option<Recording>,
}

impl Message {
    pub(super) fn input(event: Event) -> Self {
        Self {
            event,
            recording: None,
        }
    }
}

pub(super) struct Recording {
    take: DictationTake,
    id: String,
    text: String,
    source: insert::HistorySource,
}

impl Recording {
    pub(super) fn save(self, app: &AppHandle) {
        self.take
            .complete(app, &self.id, &self.text, self.source.app_name.as_deref());
    }
}

pub(super) fn accepted_recording<T>(recording: Option<T>, effects: &[Effect]) -> Option<T> {
    recording.filter(|_| {
        effects
            .iter()
            .any(|effect| matches!(effect, Effect::Delivered(_)))
    })
}

impl Worker {
    pub(super) fn deliver(&mut self, take: String, text: String) {
        let Some(route) = self
            .take_route
            .filter(|&route| super::super::provider::route_is_current(&self.app, route))
        else {
            let _ = self.tx.try_send(Message::input(Event::Escape));
            return;
        };
        let history_take = self.history_take.take();
        if self.overlay.is_onboarding() {
            let _ = self.app.emit_to(
                "console",
                ipc::EV_DICTATION_ONBOARDING,
                json!({ "takeId": take, "text": text }),
            );
            let _ = self.tx.try_send(Message::input(Event::Delivered {
                take,
                outcome: Delivery::Inserted,
            }));
            return;
        }
        let tx = self.tx.clone();
        let cancelled = Arc::new(AtomicBool::new(false));
        self.delivery = Some(cancelled.clone());
        let app = self.app.clone();
        let spawned = std::thread::Builder::new()
            .name("dictation-paste".into())
            .spawn(move || {
                let (outcome, source) =
                    insert::deliver(&app, &text, &cancelled, route, history_take.is_some());
                let recording = history_take
                    .zip(source)
                    .map(|(history_take, source)| Recording {
                        take: history_take,
                        id: take.clone(),
                        text,
                        source,
                    });
                if tx
                    .try_send(Message {
                        event: Event::Delivered { take, outcome },
                        recording,
                    })
                    .is_err()
                {
                    tracing::warn!(target: "dictation", "delivery completion could not be queued");
                }
            });
        if spawned.is_err() {
            tracing::error!(target: "dictation", "paste thread could not start");
        }
    }
}

#[cfg(test)]
#[path = "runner_delivery_tests.rs"]
mod tests;
