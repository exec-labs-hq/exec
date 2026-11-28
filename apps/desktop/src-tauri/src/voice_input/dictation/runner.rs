//! The single worker that runs a dictation take: it owns the machine and carries out its effects.
//!
//! Why: keys, timers, the voice host and the pill's buttons all arrive on different threads.
//! Funnelling them through one queue to one thread means the machine never sees two events at
//! once, with no locks around it. Slow work (a paste) runs on its own thread and reports back as
//! an event, so the worker stays free to hear Escape.
//! How it fits: `mod.rs` creates it and hands out a cloneable [`Handle`].

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError, SyncSender};
use std::sync::Arc;
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager};

use super::insert;
use super::machine::Machine;
use super::model::{Cue, Delivery, Effect, EndReason, Event, Reason, Timer};
use super::overlay::Overlay;
use crate::ipc::{self, ErrorEvent};
use crate::voice_cues::{self, VoiceCue};
use crate::voice_input::bridge::{VoiceInputBridge, WriteAcceptance};
use crate::BridgeSlot;

/// Events waiting for the worker. A person cannot outrun it: presses are far apart.
const QUEUE_DEPTH: usize = 64;

#[derive(Clone)]
pub struct Handle {
    tx: SyncSender<Event>,
}

impl Handle {
    /// Never blocks: this is called from an OS callback. A full queue drops the event.
    pub fn send(&self, event: Event) {
        if self.tx.try_send(event).is_err() {
            tracing::warn!(target: "dictation", "event dropped: worker is behind or gone");
        }
    }
}

struct Armed {
    at: Instant,
    timer: Timer,
    epoch: u64,
}

struct Worker {
    app: AppHandle,
    slot: Arc<BridgeSlot>,
    overlay: Arc<Overlay>,
    tx: SyncSender<Event>,
    machine: Machine,
    timers: Vec<Armed>,
    delivery: Option<Arc<AtomicBool>>,
    copying: Arc<AtomicBool>,
}

pub fn spawn(app: AppHandle, slot: Arc<BridgeSlot>, overlay: Arc<Overlay>) -> Handle {
    let (tx, rx) = mpsc::sync_channel(QUEUE_DEPTH);
    let mut worker = Worker {
        app,
        slot,
        overlay,
        tx: tx.clone(),
        machine: Machine::default(),
        timers: Vec::new(),
        delivery: None,
        copying: Arc::new(AtomicBool::new(false)),
    };
    let spawned = std::thread::Builder::new()
        .name("dictation".into())
        .spawn(move || loop {
            let next = worker.timers.iter().map(|armed| armed.at).min();
            let event = match next {
                None => rx.recv().map_err(|_| RecvTimeoutError::Disconnected),
                Some(at) => rx.recv_timeout(at.saturating_duration_since(Instant::now())),
            };
            match event {
                Ok(event) => worker.handle(event),
                Err(RecvTimeoutError::Timeout) => worker.fire_due(),
                Err(RecvTimeoutError::Disconnected) => return,
            }
        });
    if spawned.is_err() {
        tracing::error!(target: "dictation", "worker thread could not start");
    }
    Handle { tx }
}

impl Worker {
    fn fire_due(&mut self) {
        let now = Instant::now();
        let (due, waiting): (Vec<_>, Vec<_>) = std::mem::take(&mut self.timers)
            .into_iter()
            .partition(|armed| armed.at <= now);
        self.timers = waiting;
        for armed in due {
            self.handle(Event::Timer {
                timer: armed.timer,
                epoch: armed.epoch,
            });
        }
    }

    fn handle(&mut self, event: Event) {
        let could_copy = self.machine.can_copy();
        let effects = self.machine.handle(event);
        if !self.machine.is_delivering() {
            if let Some(cancelled) = self.delivery.take() {
                cancelled.store(true, Ordering::Release);
            }
        }
        if could_copy != self.machine.can_copy() {
            crate::tray::set_dictation_copy_available(&self.app, self.machine.can_copy());
        }
        for effect in effects {
            self.run(effect);
        }
        // Timers of a phase that has ended are dead; dropping them keeps the list at a few entries.
        let epoch = self.machine.epoch();
        self.timers.retain(|armed| armed.epoch == epoch);
    }

    fn run(&mut self, effect: Effect) {
        match effect {
            Effect::Arm { timer, ms, epoch } => {
                self.timers.push(Armed {
                    at: Instant::now() + Duration::from_millis(ms),
                    timer,
                    epoch,
                });
            }
            Effect::HostStart(take) => self.host_start(take),
            Effect::HostStop(take) => self.host(|bridge| bridge.dictation_stop(take)),
            Effect::HostCancel => self.host(|bridge| bridge.dictation_cancel()),
            Effect::HostRetry(take) => self.host(|bridge| bridge.dictation_retry(take)),
            Effect::Cue(cue) => self.cue(cue),
            Effect::Show(pill) => self.overlay.show(&self.app, pill),
            Effect::Hide => self.overlay.hide(&self.app),
            Effect::Deliver { take, text } => self.deliver(take, text),
            Effect::Copy(text) => self.copy(text),
            Effect::Notify(reason) => notify(&self.app, reason),
            Effect::Ended(reason) => record_ended(reason),
            Effect::Delivered(outcome) => {
                if outcome == Delivery::Failed {
                    tracing::warn!(target: "dictation", "delivery failed or exceeded deadline; text kept");
                }
                record_delivery(outcome);
            }
        }
    }

    fn bridge(&self) -> Option<Arc<VoiceInputBridge>> {
        self.slot.get("dictation")
    }

    /// Send one command to the host. A refused write means the host is gone, which the person
    /// sees as a failed take rather than a take that never answers.
    fn host(&self, send: impl FnOnce(&VoiceInputBridge) -> WriteAcceptance) {
        match self.bridge() {
            Some(bridge) if send(&bridge) != WriteAcceptance::Rejected => {}
            _ => tracing::warn!(target: "dictation", "host command not delivered"),
        }
    }

    fn host_start(&self, take: String) {
        let language = self
            .app
            .state::<Arc<crate::voice_settings::VoiceSettingsState>>()
            .get()
            .dictation_language;
        let accepted = self.bridge().is_some_and(|bridge| {
            bridge.dictation_start(take.clone(), language) != WriteAcceptance::Rejected
        });
        if !accepted {
            tracing::warn!(target: "dictation", "host unavailable at take start");
            let _ = self.tx.try_send(Event::Failed {
                take,
                reason: Reason::Upstream,
            });
        }
    }

    fn cue(&self, cue: Cue) {
        let sounds = self
            .app
            .state::<Arc<crate::voice_settings::VoiceSettingsState>>()
            .get()
            .dictation_sounds;
        if !sounds {
            return;
        }
        voice_cues::play(match cue {
            Cue::Start => VoiceCue::Start,
            Cue::Stop => VoiceCue::Stop,
            Cue::Warn => VoiceCue::Thinking,
            Cue::Error => VoiceCue::Error,
        });
    }

    /// Paste off the worker, so Escape and the next press are heard while it runs.
    fn deliver(&mut self, take: String, text: String) {
        let tx = self.tx.clone();
        let cancelled = Arc::new(AtomicBool::new(false));
        self.delivery = Some(cancelled.clone());
        let app = self.app.clone();
        let spawned = std::thread::Builder::new()
            .name("dictation-paste".into())
            .spawn(move || {
                let outcome = insert::deliver(&app, &text, &cancelled);
                let _ = tx.try_send(Event::Delivered { take, outcome });
            });
        if spawned.is_err() {
            tracing::error!(target: "dictation", "paste thread could not start");
        }
    }

    fn copy(&self, text: String) {
        let Some(lease) = super::copy_job::admit(&self.copying) else {
            return;
        };
        let app = self.app.clone();
        if std::thread::Builder::new()
            .name("dictation-copy".into())
            .spawn(move || {
                let _lease = lease;
                if !insert::copy(&text) {
                    notify_copy_failed(&app);
                }
            })
            .is_err()
        {
            tracing::error!(target: "dictation", "copy thread could not start");
            notify_copy_failed(&self.app);
        }
    }
}

fn error_toast(app: &AppHandle, kind: &str, message: &str) {
    ipc::emit_all(
        app,
        ipc::EV_ERROR,
        ErrorEvent {
            kind: kind.into(),
            message: message.into(),
            fix_deeplink: None,
            transient: true,
        },
    );
}

fn notify(app: &AppHandle, reason: Reason) {
    let message = match reason {
        Reason::Mic => "Exec couldn't use your microphone. Check it in Settings, then try again.",
        Reason::Auth => "Sign in to Exec to use dictation.",
        Reason::Offline => "You're offline. Dictation works again once you're connected.",
        Reason::Timeout => "Dictation took too long. Try again.",
        Reason::Upstream => "Dictation didn't work that time. Try again.",
    };
    error_toast(app, "dictation_failed", message);
}

fn notify_copy_failed(app: &AppHandle) {
    error_toast(
        app,
        "dictation_copy_failed",
        "Exec couldn't copy that. Try again.",
    );
}

fn record_ended(reason: EndReason) {
    let label = match reason {
        EndReason::Released => "released",
        EndReason::Cap => "cap",
        EndReason::Escape => "escape",
        EndReason::Error => "error",
    };
    exec_runtime_metrics::inc(
        exec_runtime_metrics::DICTATION_ENDED_TOTAL,
        &[("reason", label)],
    );
}

fn record_delivery(outcome: Delivery) {
    let label = match outcome {
        Delivery::Inserted => "inserted",
        Delivery::NoTarget => "kept",
        Delivery::Failed => "failed",
    };
    exec_runtime_metrics::inc(
        exec_runtime_metrics::DICTATION_DELIVERY_TOTAL,
        &[("outcome", label)],
    );
}
