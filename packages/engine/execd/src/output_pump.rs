//! Playback publication and completion ordering between the decoder and the device callback.
//! The control worker shares a flush gate; the hardware callback remains lock-free.

use crate::duplex::{Counters, SideSpec, PUMP_TICK};
use crate::output::Outbox;
use crate::protocol::{encode_control_out, ControlOut, PlayIdentity, SAMPLE_RATE};
use crate::resample::{i16_to_f32, StreamResampler};
use crate::ring::OutputRing;
use ringbuf::traits::{Observer, Producer};
use ringbuf::HeapProd;
use std::collections::VecDeque;
use std::sync::atomic::Ordering;
use std::sync::mpsc::SyncSender;
use std::sync::Arc;

/// Bound settlement work per pump tick; native admission bounds active plays to this count.
const MAX_SETTLED: usize = crate::playback::MAX_ACTIVE_PLAYS;

// --- output pump ------------------------------------------------------------

/// Playback side worker. Every 5 ms: report finished utterances whose last
/// sample reached the device, then move audio from the flushable OutputRing
/// toward the device ring (resampled + interleaved), tapping the same
/// samples into the far ring for the echo canceller.
///
/// Runs until `counters.run` clears. Owns the device-ring producer and the
/// far-ring producer exclusively.
pub(crate) fn run_output_pump(
    out_spec: SideSpec,
    ring: Arc<OutputRing>,
    counters: Arc<Counters>,
    mut dev_prod: HeapProd<f32>,
    mut far_prod: HeapProd<i16>,
    out_tx: Outbox,
    terminal_lifecycle_tx: SyncSender<PlayIdentity>,
) {
    let channels = out_spec.channels;
    let mut resampler = StreamResampler::new(SAMPLE_RATE, out_spec.rate);
    // (play identity, device-sample index that must be consumed) in FIFO order.
    let mut deadlines: VecDeque<(PlayIdentity, u64)> = VecDeque::new();
    let mut samples_pushed: u64 = 0;
    // Start from the acknowledged epoch, not the requested one: Ready is sent before this
    // thread runs, so a flush may already be pending. The first pass then treats it as a
    // flush and waits for the speaker's clear.
    let mut last_epoch = counters.cleared_epoch.load(Ordering::Acquire);
    let mut pull16 = vec![0i16; 1600]; // ≤100 ms of 16 k audio per cycle
    let mut pull_f32: Vec<f32> = Vec::with_capacity(1600);
    let mut resampled: Vec<f32> = Vec::with_capacity(8192);
    // Interleaved device-rate samples produced but not yet pushed (device
    // ring was full). Always a whole number of frames.
    let mut carry: Vec<f32> = Vec::with_capacity(8192);
    // True once the resampler tail was drained after the ring went idle,
    // so we do not emit endless silence pads.
    let mut tail_drained = true;

    // Flush epoch whose speaker-side clear has not been acknowledged yet. While set, no
    // post-flush audio is published: the callback would clear it with the old audio.
    let mut awaiting_ack: Option<u64> = None;
    let mut settled: Vec<PlayIdentity> = Vec::with_capacity(MAX_SETTLED);

    while counters.run.load(Ordering::Relaxed) {
        // One bounded render pass under the flush gate (ordered against `flush_output`).
        let gate = counters
            .flush_gate
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let epoch = counters.flush_epoch.load(Ordering::Relaxed);
        if epoch != last_epoch {
            last_epoch = epoch;
            // Flush: utterances not settled are killed - never "played". This must run
            // before settlement below, because the callback's discards advance the cursor.
            deadlines.clear();
            carry.clear();
            // Fresh resampler drops the <=10 ms of flushed audio inside it.
            resampler = StreamResampler::new(SAMPLE_RATE, out_spec.rate);
            tail_drained = true;
            awaiting_ack = Some(epoch);
        }
        if awaiting_ack.is_some_and(|e| counters.cleared_epoch.load(Ordering::Acquire) >= e) {
            awaiting_ack = None;
        }

        // Settle "played": everything with a deadline at or before what the device has
        // consumed or discarded has fully left the engine. Collected here, sent after the
        // gate is released so no channel work happens under it.
        settled.clear();
        let cursor = counters.samples_played.load(Ordering::Relaxed)
            + counters.samples_discarded.load(Ordering::Relaxed);
        while settled.len() < MAX_SETTLED && deadlines.front().is_some_and(|(_, d)| *d <= cursor) {
            settled.push(deadlines.pop_front().unwrap().0);
        }

        // Failed plays already have a terminal error in the dedicated output
        // lane. Releasing their control-loop lifecycle does not depend on
        // speaker progress, so do it even when the device ring is stalled.
        for play in ring.take_retired() {
            if terminal_lifecycle_tx.try_send(play).is_err() {
                counters.run.store(false, Ordering::Release);
            }
        }

        // Underrun = device ring empty while audio is queued behind it.
        if awaiting_ack.is_none()
            && samples_pushed > 0
            && dev_prod.is_empty()
            && (ring.depth_samples() > 0 || !carry.is_empty())
        {
            counters.output_underruns.fetch_add(1, Ordering::Relaxed);
        }

        // Move audio toward the device, whole frames only so multi-channel
        // interleaving never slips out of alignment.
        let vacant = if awaiting_ack.is_some() {
            0 // hold post-flush audio back until the speaker acknowledged its clear
        } else {
            dev_prod.vacant_len()
        };
        let mut space = vacant - vacant % channels;

        if space > 0 && !carry.is_empty() {
            let n = space.min(carry.len());
            let pushed = dev_prod.push_slice(&carry[..n]);
            samples_pushed += pushed as u64;
            carry.drain(..pushed);
            space -= pushed;
        }

        if space > 0 {
            let want16 = ((space / channels) as u64 * SAMPLE_RATE as u64 / out_spec.rate as u64)
                .min(pull16.len() as u64) as usize;
            let pulled = if want16 > 0 {
                ring.pull(&mut pull16[..want16])
            } else {
                0
            };
            if pulled > 0 {
                tail_drained = false;
                // Far-end tap: exactly the samples queued toward the device.
                // AEC3's delay estimator aligns them with the echo later.
                let _ = far_prod.push_slice(&pull16[..pulled]);
                pull_f32.clear();
                i16_to_f32(&pull16[..pulled], &mut pull_f32);
                resampled.clear();
                resampler.process(&pull_f32, &mut resampled);
                for s in &resampled {
                    for _ in 0..channels {
                        carry.push(*s);
                    }
                }
                let n = space.min(carry.len());
                let n = n - n % channels;
                if n > 0 {
                    let pushed = dev_prod.push_slice(&carry[..n]);
                    samples_pushed += pushed as u64;
                    carry.drain(..pushed);
                }
            } else if !tail_drained && ring.depth_samples() == 0 && !ring.source_is_open() {
                // Only a completed source may drain the filter. A temporarily empty
                // streaming ring is not EOF: padding here inserts silence mid-sentence.
                resampled.clear();
                resampler.finish(&mut resampled);
                for s in &resampled {
                    for _ in 0..channels {
                        carry.push(*s);
                    }
                }
                tail_drained = true;
            }
            // Deadline: when every device sample produced so far (pushed +
            // still in carry) has been consumed, the utterance has fully
            // left to the device. ≤10 ms early if audio sits in the
            // resampler tail — inaudible for a completion signal.
            for play in ring.take_finished() {
                deadlines.push_back((play, samples_pushed + carry.len() as u64));
            }
        }

        drop(gate);
        for play in settled.drain(..) {
            if out_tx
                .send_terminal(encode_control_out(&ControlOut::Played { play }))
                .is_ok()
                && terminal_lifecycle_tx.try_send(play).is_err()
            {
                counters.run.store(false, Ordering::Release);
            }
        }
        #[cfg(test)]
        counters.output_cycles.fetch_add(1, Ordering::Release);
        std::thread::sleep(PUMP_TICK);
    }
}
