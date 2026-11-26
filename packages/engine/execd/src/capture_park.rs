//! Input-capture parking (`EXEC_OPT_CAPTURE_PARK=1`): stop the microphone, keep everything else.
//!
//! What: when nobody is authorized to speak and nothing is playing, the OS input stream is
//! paused, so the microphone indicator goes dark and the capture pump idles. The output side
//! (playback callbacks, flush acknowledgments, played receipts) is never touched.
//! Why: an always-hot microphone costs power and shows a privacy indicator while the person is
//! not talking. Parking is only a lifecycle optimization; it never changes what is heard.
//!
//! Parks only when ALL hold: capture is explicitly muted, `watch_speech` (the 3 s post-release
//! window) and `wake_listen` (listening for the wake phrase) are off, no utterance is active, the output ring is empty, and the engine has been
//! quiet for `PARK_AFTER`, which outlasts the device tail and the 1 s far-end reference ring.
//! Wakes BEFORE anything that needs the microphone: an unmute, `watch_speech`, or playback that
//! needs the echo reference. A wake bumps `capture_epoch`, so the capture pump drops its
//! resampler history and partial frames instead of splicing old audio onto new audio.
//!
//! Runs on the control-loop thread, which owns the (non-`Send`) cpal streams. Never called from
//! an audio callback.

use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

use crate::duplex::Counters;
use crate::output::Outbox;
use crate::protocol::{encode_control_out, ConfigPatch, ControlOut, Metrics};
use crate::ring::OutputRing;

pub(crate) const SWITCH: &str = "EXEC_OPT_CAPTURE_PARK";
/// Whether the engine parks when the variable is unset. Flip only after attended microphone QA.
pub(crate) const DEFAULT_ON: bool = false;
/// Quiet time before parking. Longer than the device ring plus the 1 s far-end reference ring.
pub(crate) const PARK_AFTER: Duration = Duration::from_secs(2);
/// While parked the capture pump emits no metrics, so the control loop does, on wall-clock time.
pub(crate) const HEARTBEAT: Duration = Duration::from_secs(5);

/// The OS input stream, or a stand-in. Only ever driven from the control loop.
pub(crate) trait InputGate {
    fn pause(&mut self) -> Result<(), String>;
    fn resume(&mut self) -> Result<(), String>;
}

impl InputGate for cpal::Stream {
    fn pause(&mut self) -> Result<(), String> {
        cpal::traits::StreamTrait::pause(self).map_err(|e| e.to_string())
    }
    fn resume(&mut self) -> Result<(), String> {
        cpal::traits::StreamTrait::play(self).map_err(|e| e.to_string())
    }
}

/// Loopback has no device: parking is purely the pump discarding input.
pub(crate) struct NoDevice;

impl InputGate for NoDevice {
    fn pause(&mut self) -> Result<(), String> {
        Ok(())
    }
    fn resume(&mut self) -> Result<(), String> {
        Ok(())
    }
}

/// Same contract as `exec_domain::lifecycle_switch`: unset or empty is the shipped default, `0` is
/// off, `1` is on, anything else is off with one diagnostic.
pub(crate) fn switch_enabled(raw: Option<&str>, default_on: bool) -> bool {
    match raw.map(str::trim) {
        None | Some("") => default_on,
        Some("0") => false,
        Some("1") => true,
        Some(_) => {
            tracing::warn!(target: "lifecycle", switch = SWITCH, "invalid lifecycle switch value; keeping previous lifecycle");
            false
        }
    }
}

/// What the control loop knows right now.
pub(crate) struct Quiet<'a> {
    pub(crate) config: &'a ConfigPatch,
    pub(crate) no_active_plays: bool,
    pub(crate) ring: &'a OutputRing,
}

pub(crate) struct CapturePark {
    enabled: bool,
    gate: Box<dyn InputGate>,
    parked: bool,
    quiet_since: Instant,
    last_heartbeat: Instant,
}

impl CapturePark {
    pub(crate) fn new(enabled: bool, gate: Box<dyn InputGate>, now: Instant) -> Self {
        Self {
            enabled,
            gate,
            parked: false,
            quiet_since: now,
            last_heartbeat: now,
        }
    }

    /// Reads `EXEC_OPT_CAPTURE_PARK` once, at engine start.
    pub(crate) fn from_env(gate: Box<dyn InputGate>) -> Self {
        let enabled = switch_enabled(std::env::var(SWITCH).ok().as_deref(), DEFAULT_ON);
        Self::new(enabled, gate, Instant::now())
    }

    #[cfg(test)]
    pub(crate) fn is_parked(&self) -> bool {
        self.parked
    }

    /// Anything that could need the microphone or the echo reference restarts the quiet period.
    pub(crate) fn note_activity(&mut self, now: Instant) {
        self.quiet_since = now;
    }

    /// Applies a config patch's effect on parking. Wakes first, so the detector never sees an
    /// unmute before the microphone is running.
    pub(crate) fn on_config(
        &mut self,
        patch: &ConfigPatch,
        counters: &Counters,
        out: &Outbox,
        now: Instant,
    ) {
        self.note_activity(now);
        if patch.muted == Some(false)
            || patch.watch_speech == Some(true)
            || patch.wake_listen == Some(true)
        {
            self.wake(counters, out);
        }
    }

    /// Playback needs the echo reference, so the microphone must be running before it starts.
    pub(crate) fn before_playback(&mut self, counters: &Counters, out: &Outbox, now: Instant) {
        self.note_activity(now);
        self.wake(counters, out);
    }

    /// Called every control-loop tick. Parks when eligible; heartbeats while parked.
    pub(crate) fn tick(
        &mut self,
        quiet: &Quiet<'_>,
        counters: &Counters,
        out: &Outbox,
        now: Instant,
    ) {
        if !self.enabled {
            return;
        }
        if self.parked {
            if now.duration_since(self.last_heartbeat) >= HEARTBEAT {
                self.last_heartbeat = now;
                send_heartbeat(counters, quiet.ring, out);
            }
            return;
        }
        if self.eligible(quiet) && now.duration_since(self.quiet_since) >= PARK_AFTER {
            self.park(counters, out, now);
        }
    }

    fn eligible(&self, quiet: &Quiet<'_>) -> bool {
        quiet.config.muted == Some(true)
            && quiet.config.watch_speech != Some(true)
            && quiet.config.wake_listen != Some(true)
            && quiet.no_active_plays
            && quiet.ring.depth_samples() == 0
    }

    fn park(&mut self, counters: &Counters, out: &Outbox, now: Instant) {
        if let Err(message) = self.gate.pause() {
            // The stream keeps running; stay awake and try again after another quiet period.
            let _ = out.send(encode_control_out(&ControlOut::Error {
                message: format!("failed to pause microphone input: {message}"),
                play: None,
            }));
            self.quiet_since = now;
            return;
        }
        counters.park_capture();
        self.parked = true;
        self.last_heartbeat = now;
    }

    fn wake(&mut self, counters: &Counters, out: &Outbox) {
        if !self.parked {
            return;
        }
        self.parked = false;
        // Order matters: let the pump clear stale rings and realign first, then start the device,
        // so the first microphone samples and echo references are never wiped on wake.
        counters.wake_capture();
        if let Err(message) = self.gate.resume() {
            // A device that cannot restart will not park again: fail safe, and say so.
            self.enabled = false;
            let _ = out.send(encode_control_out(&ControlOut::Error {
                message: format!("failed to resume microphone input: {message}"),
                play: None,
            }));
        }
    }
}

fn send_heartbeat(counters: &Counters, ring: &OutputRing, out: &Outbox) {
    let _ = out.send(encode_control_out(&ControlOut::Metrics(Metrics {
        frames_captured: counters.frames_captured.load(Ordering::Relaxed),
        ring_ms: (ring.depth_samples() as u64 * 1000) / crate::protocol::SAMPLE_RATE as u64,
        input_overruns: counters.input_overruns.load(Ordering::Relaxed),
        output_underruns: counters.output_underruns.load(Ordering::Relaxed),
        outbound_drops: counters.outbound_drops.load(Ordering::Relaxed),
    })));
}

#[cfg(test)]
#[path = "capture_park_onset_tests.rs"]
mod onset_tests;
#[cfg(test)]
#[path = "capture_park_pump_tests.rs"]
mod pump_tests;
#[cfg(test)]
#[path = "capture_park_switch_tests.rs"]
mod switch_tests;
#[cfg(test)]
#[path = "capture_park_tests.rs"]
mod tests;
