//! Microphone capture pump and parking handshake (`ParkSync`).
//!
//! Runs on an ordinary worker thread; CoreAudio I/O callbacks never touch `ParkSync` or take locks.

use crate::aec::{AecBackend, AEC_BLOCK};
use crate::detect::CaptureFrame;
use crate::duplex::{Counters, SideSpec, PUMP_TICK};
use crate::echo_accumulator::EchoAccumulator;
use crate::output::Outbox;
use crate::protocol::{
    encode_control_out, encode_mic_frame, ControlOut, Metrics, FRAME_SAMPLES, SAMPLE_RATE,
};
use crate::resample::{downmix_to_mono, StreamResampler, UplinkResampler};
use crate::ring::OutputRing;
use ringbuf::traits::{Consumer, Observer};
use ringbuf::HeapCons;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::SyncSender;
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

const WAKE_ACK_GRACE: Duration = Duration::from_millis(250);
const SPINUP_FAR_CAP: usize = 4 * AEC_BLOCK;

#[derive(Default)]
struct ParkSyncState {
    parked: bool,
    epoch: u64,
    acked_epoch: u64,
    pump_running: bool,
}

/// Synchronizes park/wake transitions strictly between the control thread and `run_capture_pump`.
#[derive(Default)]
pub(crate) struct ParkSync {
    mu: Mutex<ParkSyncState>,
    cv: Condvar,
}

struct PumpRegistration<'a>(&'a ParkSync);

impl Drop for PumpRegistration<'_> {
    fn drop(&mut self) {
        let mut st = self.0.mu.lock().unwrap_or_else(|e| e.into_inner());
        st.pump_running = false;
        self.0.cv.notify_all();
    }
}

impl ParkSync {
    fn register_pump(&self) -> (PumpRegistration<'_>, u64) {
        let mut st = self.mu.lock().unwrap_or_else(|e| e.into_inner());
        st.pump_running = true;
        st.acked_epoch = st.epoch;
        (PumpRegistration(self), st.epoch)
    }

    pub(crate) fn park(&self, parked_flag: &AtomicBool) {
        let mut st = self.mu.lock().unwrap_or_else(|e| e.into_inner());
        st.parked = true;
        parked_flag.store(true, Ordering::Release);
        self.cv.notify_all();
    }

    pub(crate) fn wake(&self, parked_flag: &AtomicBool, epoch_atom: &AtomicU64, run: &AtomicBool) {
        let mut st = self.mu.lock().unwrap_or_else(|e| e.into_inner());
        st.parked = false;
        st.epoch += 1;
        let target = st.epoch;
        epoch_atom.store(target, Ordering::Release);
        parked_flag.store(false, Ordering::Release);
        self.cv.notify_all();
        if !st.pump_running {
            return;
        }
        let deadline = Instant::now() + WAKE_ACK_GRACE;
        while st.pump_running && st.acked_epoch < target && run.load(Ordering::Acquire) {
            let now = Instant::now();
            if now >= deadline {
                break;
            }
            let (next, _) = self
                .cv
                .wait_timeout(st, deadline - now)
                .unwrap_or_else(|e| e.into_inner());
            st = next;
        }
    }

    pub(crate) fn notify_shutdown(&self) {
        let _st = self.mu.lock().unwrap_or_else(|e| e.into_inner());
        self.cv.notify_all();
    }
}

/// Mic side worker. Every 5 ms when awake: drain the input ring, fold to mono,
/// resample to 16 kHz, run each 10 ms block through the echo canceller, and emit 20 ms frames.
/// Sleeps on `ParkSync` with zero wakeups while parked.
#[allow(clippy::too_many_arguments)]
pub fn run_capture_pump(
    in_spec: SideSpec,
    ring: Arc<OutputRing>,
    counters: Arc<Counters>,
    mut in_cons: HeapCons<f32>,
    mut far_cons: HeapCons<i16>,
    mut aec: Box<dyn AecBackend>,
    detect_tx: Option<SyncSender<CaptureFrame>>,
    out_tx: Outbox,
) {
    let (_pump_reg, mut last_capture_epoch) = counters.park_sync.register_pump();
    let channels = in_spec.channels;
    let mut resampler = StreamResampler::new(in_spec.rate, SAMPLE_RATE);
    let mut last_epoch = counters.flush_epoch.load(Ordering::Relaxed);
    let mut awaiting_post_wake_capture = false;
    let mut popped = vec![0f32; 4800];
    let mut mono: Vec<f32> = Vec::with_capacity(4800);
    let mut at16: Vec<f32> = Vec::with_capacity(4800);
    let mut pend16: Vec<f32> = Vec::with_capacity(4800);
    let mut far_block = [0i16; AEC_BLOCK];
    let mut cap_block = [0i16; AEC_BLOCK];
    let mut raw_block = [0i16; AEC_BLOCK];
    let mut frame_acc: Vec<i16> = Vec::with_capacity(FRAME_SAMPLES);
    let mut uplink_resampler = UplinkResampler::new();
    let mut echo_acc = EchoAccumulator::default();
    const METRICS_EVERY: u64 = 250;

    while counters.run.load(Ordering::Acquire) {
        let parked_now = counters.capture_parked.load(Ordering::Acquire);
        let epoch_now = counters.capture_epoch.load(Ordering::Acquire);
        if parked_now || epoch_now != last_capture_epoch {
            #[cfg(test)]
            if parked_now {
                counters.hit_park_check_hook();
            }
            let mut st = counters
                .park_sync
                .mu
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            if st.parked {
                in_cons.clear();
                far_cons.clear();
                while st.parked && counters.run.load(Ordering::Acquire) {
                    st = counters
                        .park_sync
                        .cv
                        .wait(st)
                        .unwrap_or_else(|e| e.into_inner());
                }
                if !counters.run.load(Ordering::Acquire) {
                    break;
                }
            }
            if st.epoch != last_capture_epoch {
                // Runs before `wake_capture` unblocks `gate.resume()` or `PlayBegin`.
                in_cons.clear();
                far_cons.clear();
                last_capture_epoch = st.epoch;
                last_epoch = counters.flush_epoch.load(Ordering::Relaxed);
                resampler = StreamResampler::new(in_spec.rate, SAMPLE_RATE);
                uplink_resampler.reset();
                pend16.clear();
                frame_acc.clear();
                echo_acc = EchoAccumulator::default();
                awaiting_post_wake_capture = true;
                st.acked_epoch = st.epoch;
                counters.park_sync.cv.notify_all();
            }
            drop(st);
        }

        let epoch = counters.flush_epoch.load(Ordering::Relaxed);
        if epoch != last_epoch {
            last_epoch = epoch;
            far_cons.clear();
        }

        loop {
            let want = popped.len() - popped.len() % channels;
            let n = in_cons.pop_slice(&mut popped[..want]);
            if n == 0 {
                break;
            }
            mono.clear();
            downmix_to_mono(&popped[..n], channels, &mut mono);
            at16.clear();
            resampler.process(&mono, &mut at16);
            pend16.extend_from_slice(&at16);
            if n < want {
                break;
            }
        }

        if awaiting_post_wake_capture {
            if pend16.len() < AEC_BLOCK {
                let excess = far_cons.occupied_len().saturating_sub(SPINUP_FAR_CAP);
                if excess > 0 {
                    far_cons.skip(excess);
                }
            } else {
                // Align far-end reference causally with the first post-wake capture callback.
                let keep = (pend16.len() / AEC_BLOCK).max(1) * AEC_BLOCK;
                let excess = far_cons.occupied_len().saturating_sub(keep);
                if excess > 0 {
                    far_cons.skip(excess);
                }
                awaiting_post_wake_capture = false;
            }
        }

        let mut off = 0;
        while pend16.len() - off >= AEC_BLOCK {
            for (dst, src) in cap_block.iter_mut().zip(&pend16[off..off + AEC_BLOCK]) {
                *dst = (src.clamp(-1.0, 1.0) * 32767.0) as i16;
            }
            raw_block.copy_from_slice(&cap_block);
            let got = far_cons.pop_slice(&mut far_block);
            far_block[got..].fill(0);
            aec.process_render(&far_block);
            aec.process_capture(&mut cap_block);
            echo_acc.push_block(&raw_block, &far_block, &cap_block);
            frame_acc.extend_from_slice(&cap_block);
            if frame_acc.len() == FRAME_SAMPLES {
                match &detect_tx {
                    Some(tx) => {
                        let _ = tx.try_send(CaptureFrame {
                            pcm: frame_acc.clone(),
                            echo: Some(echo_acc.finish()),
                        });
                    }
                    None => {
                        if let Some(frame) = uplink_resampler.process_frame(&frame_acc) {
                            let _ = out_tx.send(encode_mic_frame(&frame));
                        }
                    }
                }
                frame_acc.clear();
                echo_acc = EchoAccumulator::default();
                let frames = counters.frames_captured.fetch_add(1, Ordering::Relaxed) + 1;
                if frames.is_multiple_of(METRICS_EVERY) {
                    let _ = out_tx.send(encode_control_out(&ControlOut::Metrics(Metrics {
                        frames_captured: frames,
                        ring_ms: (ring.depth_samples() as u64 * 1000) / SAMPLE_RATE as u64,
                        input_overruns: counters.input_overruns.load(Ordering::Relaxed),
                        output_underruns: counters.output_underruns.load(Ordering::Relaxed),
                        outbound_drops: counters.outbound_drops.load(Ordering::Relaxed),
                    })));
                }
            }
            off += AEC_BLOCK;
        }
        pend16.drain(..off);

        std::thread::sleep(PUMP_TICK);
    }
}
