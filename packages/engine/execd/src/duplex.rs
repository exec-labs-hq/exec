//! Full-duplex audio: mic in and speaker out on one engine, echo-cancelled.
//!
//! What: opens cpal input+output streams at whatever rate/format the devices
//! natively use, and runs the two "pump" threads that move samples between
//! the real-time callbacks and the rest of the engine.
//! Why: this is the module that replaces the old sox/ffplay child processes —
//! one process owning both directions is what makes echo cancellation
//! possible (the canceller must see exactly what the speaker plays).
//! Data flow, capture side: `mic callback → input ring → capture pump:
//! downmix → resample 16 k → AEC → 20 ms frames → detect thread (live)
//! or stdout writer (tests)`.
//! Data flow, playback side: `OutputRing → output pump: resample to device
//! rate → device ring → speaker callback` with a side tap `→ far ring → AEC
//! render reference`.
//!
//! Plain English: audio hardware calls two tiny functions ("callbacks") at
//! rigid deadlines — miss one and the user hears a click. So the callbacks
//! do almost nothing: they copy samples into/out of pre-sized lock-free
//! ring buffers (shared queues that need no locks) and update counters.
//! Two ordinary threads, the "pumps", wake every 5 ms and do the real work
//! on either side of those queues: format conversion, resampling, echo
//! cancellation, framing. Barge-in uses a shared flush counter: when it
//! bumps, the speaker callback throws away everything queued (silence
//! within ~15 ms) and the pumps discard their in-flight scraps.
//!
//! Real-time constraint (load-bearing): nothing inside the two audio
//! callbacks may allocate memory, take a lock, or do file/network I/O.
//! Buffers are pre-allocated and moved into the callbacks; communication
//! is lock-free rings + atomic counters only.

use crate::aec::{AecBackend, AEC_BLOCK};
use crate::detect::CaptureFrame;
use crate::output::Outbox;
use crate::protocol::{
    encode_control_out, encode_mic_frame, ControlOut, EchoMetrics, Metrics, PlayIdentity,
    FRAME_SAMPLES, SAMPLE_RATE,
};
use crate::resample::{downmix_to_mono, i16_to_f32, StreamResampler, UplinkResampler};
use crate::ring::OutputRing;
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{FromSample, Sample, SizedSample};
use ringbuf::traits::{Consumer, Observer, Producer, Split};
use ringbuf::{HeapCons, HeapProd, HeapRb};
use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::SyncSender;
use std::sync::Arc;
use std::time::Duration;

// --- shared engine state ---------------------------------------------------

/// Pump cycle period. Short enough that flush/played react fast; long
/// enough that two extra threads cost ~0 CPU.
const PUMP_TICK: Duration = Duration::from_millis(5);

/// Device-side ring capacity in milliseconds. Everything past the flushable
/// OutputRing lives here + the OS buffer (~15 ms), keeping worst-case
/// audio-after-flush well under the 100 ms budget (barge-in requirement).
const DEVICE_RING_MS: usize = 50;

/// Mic-side ring capacity: generous 500 ms so a briefly stalled pump loses
/// nothing; overruns are counted, not silently swallowed.
const INPUT_RING_MS: usize = 500;

/// Far-end reference ring: 1 s of 16 kHz mono. Depth mirrors device latency
/// (tens of ms); 1 s of headroom means overflow only if capture stalls hard.
const FAR_RING_SAMPLES: usize = SAMPLE_RATE as usize;

/// Counters and flags shared by callbacks, pumps and the control loop.
/// All lock-free (`Atomic*` = numbers safely shared between threads).
pub struct Counters {
    /// Bumped once per `flush`. Every audio holder compares against its
    /// last-seen value and discards stale sound when it changes.
    pub flush_epoch: AtomicU64,
    /// Interleaved device samples the speaker callback has consumed.
    /// Played-deadlines are measured against this.
    pub samples_played: AtomicU64,
    /// Mic samples dropped because the input ring was full.
    pub input_overruns: AtomicU64,
    /// Times the device ring ran dry while audio was still queued.
    pub output_underruns: AtomicU64,
    /// 20 ms mic frames shipped since startup.
    pub frames_captured: AtomicU64,
    /// Protocol messages dropped because bounded stdout lanes were saturated.
    pub outbound_drops: AtomicU64,
    /// Global run flag; cleared on shutdown so all threads exit their loops.
    pub run: AtomicBool,
    /// A terminal receipt could not enter its reserved output lane. The main
    /// thread must return without joining a potentially blocked stdout writer
    /// so the child closes its pipe and Core rejects live plays immediately.
    pub terminal_delivery_failed: AtomicBool,
}

impl Default for Counters {
    fn default() -> Self {
        Self::new()
    }
}

impl Counters {
    /// Fresh counters with `run` already true.
    pub fn new() -> Self {
        Self {
            flush_epoch: AtomicU64::new(0),
            samples_played: AtomicU64::new(0),
            input_overruns: AtomicU64::new(0),
            output_underruns: AtomicU64::new(0),
            frames_captured: AtomicU64::new(0),
            outbound_drops: AtomicU64::new(0),
            run: AtomicBool::new(true),
            terminal_delivery_failed: AtomicBool::new(false),
        }
    }
}

/// Rate/channel shape of one side of the duplex (a real device or the
/// loopback fake). Everything else in this module is derived from these.
#[derive(Debug, Clone)]
pub struct SideSpec {
    /// Human-readable device name, reported in the `devices` message.
    pub name: String,
    /// Native sample rate in Hz.
    pub rate: u32,
    /// Interleaved channel count.
    pub channels: usize,
}

/// Allocate the three sample rings sized for the given device shapes.
/// Returns ((input producer, consumer), (device-out producer, consumer),
/// (far-tap producer, consumer)) — producers/consumers get moved to their
/// single owner thread each (that single-owner rule is what makes the
/// rings safe without locks).
#[allow(clippy::type_complexity)]
pub fn make_rings(
    input: &SideSpec,
    output: &SideSpec,
) -> (
    (HeapProd<f32>, HeapCons<f32>),
    (HeapProd<f32>, HeapCons<f32>),
    (HeapProd<i16>, HeapCons<i16>),
) {
    let in_cap = input.rate as usize * input.channels * INPUT_RING_MS / 1000;
    let out_cap = output.rate as usize * output.channels * DEVICE_RING_MS / 1000;
    let (in_prod, in_cons) = HeapRb::<f32>::new(in_cap).split();
    let (dev_prod, dev_cons) = HeapRb::<f32>::new(out_cap).split();
    let (far_prod, far_cons) = HeapRb::<i16>::new(FAR_RING_SAMPLES).split();
    (
        (in_prod, in_cons),
        (dev_prod, dev_cons),
        (far_prod, far_cons),
    )
}

// --- output pump ------------------------------------------------------------

/// Playback side worker. Every 5 ms: report finished utterances whose last
/// sample reached the device, then move audio from the flushable OutputRing
/// toward the device ring (resampled + interleaved), tapping the same
/// samples into the far ring for the echo canceller.
///
/// Runs until `counters.run` clears. Owns the device-ring producer and the
/// far-ring producer exclusively.
pub fn run_output_pump(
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
    let mut last_epoch = counters.flush_epoch.load(Ordering::Relaxed);
    let mut pull16 = vec![0i16; 1600]; // ≤100 ms of 16 k audio per cycle
    let mut pull_f32: Vec<f32> = Vec::with_capacity(1600);
    let mut resampled: Vec<f32> = Vec::with_capacity(8192);
    // Interleaved device-rate samples produced but not yet pushed (device
    // ring was full). Always a whole number of frames.
    let mut carry: Vec<f32> = Vec::with_capacity(8192);
    // True once the resampler tail was drained after the ring went idle,
    // so we do not emit endless silence pads.
    let mut tail_drained = true;

    while counters.run.load(Ordering::Relaxed) {
        // Settle "played": everything with a deadline at or before what the
        // device has actually consumed has fully left the engine.
        let played = counters.samples_played.load(Ordering::Relaxed);
        while deadlines.front().is_some_and(|(_, d)| *d <= played) {
            let (play, _) = deadlines.pop_front().unwrap();
            if out_tx
                .send_terminal(encode_control_out(&ControlOut::Played { play }))
                .is_ok()
                && terminal_lifecycle_tx.try_send(play).is_err()
            {
                counters.run.store(false, Ordering::Release);
            }
        }

        let epoch = counters.flush_epoch.load(Ordering::Relaxed);
        if epoch != last_epoch {
            last_epoch = epoch;
            // Flush: utterances not settled above are killed — never "played".
            deadlines.clear();
            carry.clear();
            // Fresh resampler drops the ≤10 ms of flushed audio inside it.
            resampler = StreamResampler::new(SAMPLE_RATE, out_spec.rate);
            tail_drained = true;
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
        if samples_pushed > 0
            && dev_prod.is_empty()
            && (ring.depth_samples() > 0 || !carry.is_empty())
        {
            counters.output_underruns.fetch_add(1, Ordering::Relaxed);
        }

        // Move audio toward the device, whole frames only so multi-channel
        // interleaving never slips out of alignment.
        let vacant = dev_prod.vacant_len();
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
            } else if !tail_drained && ring.depth_samples() == 0 {
                // Ring went idle: push the resampler's ~2 ms internal tail
                // out once, so the very end of the last utterance plays.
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

        std::thread::sleep(PUMP_TICK);
    }
}

// --- capture pump ----------------------------------------------------------

/// Mic side worker. Every 5 ms: drain the input ring, fold to mono,
/// resample to 16 kHz, run each 10 ms block through the echo canceller
/// (render reference first, capture second), and hand every full 20 ms
/// frame onward. With `detect_tx` attached (live mode) frames go to the
/// perception thread, which owns shipping them (gated or not) plus the
/// speech/turn events; with `None` (unit tests) frames ship directly.
/// Owns the input-ring consumer, the far-ring consumer and the AEC backend
/// exclusively.
// One argument per moving part it owns; bundling them into a struct would
// only rename the same eight things.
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
    let channels = in_spec.channels;
    let mut resampler = StreamResampler::new(in_spec.rate, SAMPLE_RATE);
    let mut last_epoch = counters.flush_epoch.load(Ordering::Relaxed);
    let mut popped = vec![0f32; 4800];
    let mut mono: Vec<f32> = Vec::with_capacity(4800);
    let mut at16: Vec<f32> = Vec::with_capacity(4800);
    // 16 kHz samples waiting to fill complete 10 ms AEC blocks.
    let mut pend16: Vec<f32> = Vec::with_capacity(4800);
    let mut far_block = [0i16; AEC_BLOCK];
    let mut cap_block = [0i16; AEC_BLOCK];
    let mut raw_block = [0i16; AEC_BLOCK];
    // Half a frame (one AEC block) may be pending between cycles.
    let mut frame_acc: Vec<i16> = Vec::with_capacity(FRAME_SAMPLES);
    let mut uplink_resampler = UplinkResampler::new();
    let mut echo_acc = EchoAccumulator::default();
    // Metrics every 250 frames = every 5 s of capture.
    const METRICS_EVERY: u64 = 250;

    while counters.run.load(Ordering::Relaxed) {
        let epoch = counters.flush_epoch.load(Ordering::Relaxed);
        if epoch != last_epoch {
            last_epoch = epoch;
            // Far reference for flushed audio would poison the echo model
            // with sound that never actually played.
            far_cons.clear();
        }

        // Drain whatever the mic callback delivered since last cycle.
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

        // Echo-cancel in fixed 10 ms blocks; ship every completed 20 ms frame.
        let mut off = 0;
        while pend16.len() - off >= AEC_BLOCK {
            for (dst, src) in cap_block.iter_mut().zip(&pend16[off..off + AEC_BLOCK]) {
                *dst = (src.clamp(-1.0, 1.0) * 32767.0) as i16;
            }
            raw_block.copy_from_slice(&cap_block);
            let got = far_cons.pop_slice(&mut far_block);
            far_block[got..].fill(0); // nothing playing → silent far end
            aec.process_render(&far_block);
            aec.process_capture(&mut cap_block);
            echo_acc.push_block(&raw_block, &far_block, &cap_block);
            frame_acc.extend_from_slice(&cap_block);
            if frame_acc.len() == FRAME_SAMPLES {
                // Perception (VAD + turn detection + gated shipping) lives
                // on its own thread so a ~50 ms turn-model inference can
                // never stall this real-time pump.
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

#[derive(Default)]
struct EchoAccumulator {
    mic_sq: f64,
    far_sq: f64,
    aec_sq: f64,
    dot: f64,
    samples: u32,
}

impl EchoAccumulator {
    fn push_block(&mut self, mic: &[i16], far: &[i16], aec: &[i16]) {
        for ((m, f), a) in mic.iter().zip(far.iter()).zip(aec.iter()) {
            let m = *m as f64 / 32768.0;
            let f = *f as f64 / 32768.0;
            let a = *a as f64 / 32768.0;
            self.mic_sq += m * m;
            self.far_sq += f * f;
            self.aec_sq += a * a;
            self.dot += m * f;
            self.samples += 1;
        }
    }

    fn finish(&self) -> EchoMetrics {
        let n = self.samples.max(1) as f64;
        let denom = (self.mic_sq * self.far_sq).sqrt();
        EchoMetrics {
            mic_rms: (self.mic_sq / n).sqrt(),
            far_rms: (self.far_sq / n).sqrt(),
            aec_rms: (self.aec_sq / n).sqrt(),
            echo_correlation: if denom > 1e-9 {
                (self.dot / denom).abs().clamp(0.0, 1.0)
            } else {
                0.0
            },
        }
    }
}

// --- real cpal devices -------------------------------------------------------

/// The system's default input and output devices with their native configs.
/// Queried before ring allocation because ring sizes depend on the rates.
pub struct RealDevices {
    input: cpal::Device,
    input_config: cpal::SupportedStreamConfig,
    output: cpal::Device,
    output_config: cpal::SupportedStreamConfig,
    /// Shape of the input side (name/rate/channels) for pumps + `devices` msg.
    pub input_spec: SideSpec,
    /// Shape of the output side.
    pub output_spec: SideSpec,
}

/// Find default devices. Errors are strings ready for an `error` message —
/// a machine with no mic must fail loudly, not mysteriously.
pub fn discover_devices() -> Result<RealDevices, String> {
    let host = cpal::default_host();
    let input = host
        .default_input_device()
        .ok_or("no default input device (microphone)")?;
    let output = host
        .default_output_device()
        .ok_or("no default output device (speakers)")?;
    let input_config = input
        .default_input_config()
        .map_err(|e| format!("query input config: {e}"))?;
    let output_config = output
        .default_output_config()
        .map_err(|e| format!("query output config: {e}"))?;
    let input_spec = SideSpec {
        name: input.name().unwrap_or_else(|_| "unknown input".into()),
        rate: input_config.sample_rate().0,
        channels: input_config.channels() as usize,
    };
    let output_spec = SideSpec {
        name: output.name().unwrap_or_else(|_| "unknown output".into()),
        rate: output_config.sample_rate().0,
        channels: output_config.channels() as usize,
    };
    Ok(RealDevices {
        input,
        input_config,
        output,
        output_config,
        input_spec,
        output_spec,
    })
}

impl RealDevices {
    /// Build + start both streams. The returned `Stream`s must stay alive
    /// (dropping them stops audio); the caller keeps them in scope. They are
    /// deliberately not Send — they live on the main thread.
    pub fn start_streams(
        &self,
        counters: Arc<Counters>,
        in_prod: HeapProd<f32>,
        dev_cons: HeapCons<f32>,
        err_tx: Outbox,
    ) -> Result<(cpal::Stream, cpal::Stream), String> {
        let in_stream = build_input_stream(
            &self.input,
            &self.input_config,
            self.input_spec.channels,
            Arc::clone(&counters),
            in_prod,
            err_tx.clone(),
        )?;
        let out_stream = build_output_stream(
            &self.output,
            &self.output_config,
            self.output_spec.channels,
            counters,
            dev_cons,
            err_tx,
        )?;
        in_stream.play().map_err(|e| format!("start input: {e}"))?;
        out_stream
            .play()
            .map_err(|e| format!("start output: {e}"))?;
        Ok((in_stream, out_stream))
    }
}

/// Expand a match over cpal's runtime sample format into a call to a
/// generic function — one compiled callback per format actually used.
macro_rules! for_sample_format {
    ($format:expr, $build:ident, $($args:expr),*) => {
        match $format {
            cpal::SampleFormat::F32 => $build::<f32>($($args),*),
            cpal::SampleFormat::I16 => $build::<i16>($($args),*),
            cpal::SampleFormat::U16 => $build::<u16>($($args),*),
            cpal::SampleFormat::I32 => $build::<i32>($($args),*),
            cpal::SampleFormat::U32 => $build::<u32>($($args),*),
            cpal::SampleFormat::F64 => $build::<f64>($($args),*),
            cpal::SampleFormat::I8 => $build::<i8>($($args),*),
            cpal::SampleFormat::U8 => $build::<u8>($($args),*),
            other => Err(format!("unsupported device sample format {other:?}")),
        }
    };
}

fn build_input_stream(
    device: &cpal::Device,
    config: &cpal::SupportedStreamConfig,
    channels: usize,
    counters: Arc<Counters>,
    prod: HeapProd<f32>,
    err_tx: Outbox,
) -> Result<cpal::Stream, String> {
    let stream_config = config.config();
    for_sample_format!(
        config.sample_format(),
        build_input_typed,
        device,
        &stream_config,
        channels,
        counters,
        prod,
        err_tx
    )
}

/// Input callback: convert native samples to f32 and push whole frames into
/// the input ring. No allocation, no locks (see module header constraint).
fn build_input_typed<T>(
    device: &cpal::Device,
    config: &cpal::StreamConfig,
    channels: usize,
    counters: Arc<Counters>,
    mut prod: HeapProd<f32>,
    err_tx: Outbox,
) -> Result<cpal::Stream, String>
where
    T: SizedSample,
    f32: FromSample<T>,
{
    // Pre-allocated once here, reused inside every callback invocation.
    let mut tmp = vec![0f32; 4096 - 4096 % channels.max(1)];
    device
        .build_input_stream::<T, _, _>(
            config,
            move |data, _| {
                let mut i = 0;
                while i < data.len() {
                    let mut n = (data.len() - i).min(tmp.len());
                    n -= n % channels; // whole frames only, or interleaving slips
                    if n == 0 {
                        break;
                    }
                    for (dst, src) in tmp[..n].iter_mut().zip(&data[i..i + n]) {
                        *dst = f32::from_sample(*src);
                    }
                    let vacant = prod.vacant_len();
                    let can = n.min(vacant - vacant % channels);
                    let can = can - can % channels;
                    if can > 0 {
                        prod.push_slice(&tmp[..can]);
                    }
                    if can < n {
                        // Ring full: count the dropped samples instead of
                        // blocking the audio thread.
                        counters
                            .input_overruns
                            .fetch_add((n - can) as u64, Ordering::Relaxed);
                    }
                    i += n;
                }
            },
            report_stream_error(err_tx),
            None,
        )
        .map_err(|e| format!("build input stream: {e}"))
}

fn build_output_stream(
    device: &cpal::Device,
    config: &cpal::SupportedStreamConfig,
    channels: usize,
    counters: Arc<Counters>,
    cons: HeapCons<f32>,
    err_tx: Outbox,
) -> Result<cpal::Stream, String> {
    let stream_config = config.config();
    for_sample_format!(
        config.sample_format(),
        build_output_typed,
        device,
        &stream_config,
        channels,
        counters,
        cons,
        err_tx
    )
}

/// Output callback: pop queued device-rate samples, convert to the native
/// format, zero-fill the rest. Honors the flush counter by discarding the
/// whole ring the first callback after a flush — that plus the small ring
/// is why barge-in goes silent in ~15 ms.
fn build_output_typed<T>(
    device: &cpal::Device,
    config: &cpal::StreamConfig,
    channels: usize,
    counters: Arc<Counters>,
    mut cons: HeapCons<f32>,
    err_tx: Outbox,
) -> Result<cpal::Stream, String>
where
    T: SizedSample + FromSample<f32>,
{
    let mut tmp = vec![0f32; 4096 - 4096 % channels.max(1)];
    let mut last_epoch = counters.flush_epoch.load(Ordering::Relaxed);
    device
        .build_output_stream::<T, _, _>(
            config,
            move |data, _| {
                let epoch = counters.flush_epoch.load(Ordering::Relaxed);
                if epoch != last_epoch {
                    last_epoch = epoch;
                    cons.clear(); // flush: drop queued audio right now
                }
                let mut filled = 0;
                while filled < data.len() {
                    let want = (data.len() - filled).min(tmp.len());
                    let n = cons.pop_slice(&mut tmp[..want]);
                    if n == 0 {
                        break;
                    }
                    for (dst, src) in data[filled..filled + n].iter_mut().zip(&tmp[..n]) {
                        *dst = T::from_sample(*src);
                    }
                    filled += n;
                }
                counters
                    .samples_played
                    .fetch_add(filled as u64, Ordering::Relaxed);
                // Nothing queued → silence, never stale memory.
                for s in &mut data[filled..] {
                    *s = T::EQUILIBRIUM;
                }
            },
            report_stream_error(err_tx),
            None,
        )
        .map_err(|e| format!("build output stream: {e}"))
}

/// Device errors (unplugged headset, format change) become protocol `error`
/// messages. Allocation here is fine: this path only runs on rare failures.
fn report_stream_error(err_tx: Outbox) -> impl FnMut(cpal::StreamError) {
    move |e| {
        let _ = err_tx.send(encode_control_out(&ControlOut::Error {
            message: format!("audio stream error: {e}"),
            play: None,
        }));
    }
}

// --- tests ----------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use crate::aec::NoneAec;

    /// Whole-path pump test without hardware: queue PCM for two utterances,
    /// run real pump threads against a fake 16 k mono "device" (this test
    /// plays the device role by popping the device ring), and check frames
    /// ship, "played" fires in order, and flush kills queued audio.
    #[test]
    fn pumps_ship_frames_and_report_played_and_flush_kills() {
        let spec = SideSpec {
            name: "test".into(),
            rate: 16_000,
            channels: 1,
        };
        let ring = Arc::new(OutputRing::new());
        let counters = Arc::new(Counters::new());
        let ((mut in_prod, in_cons), (dev_prod, mut dev_cons), (far_prod, far_cons)) =
            make_rings(&spec, &spec);
        let (out_tx, terminal_rx, control_rx, realtime_rx) =
            crate::output::Outbox::test(Arc::clone(&counters));
        let (terminal_lifecycle_tx, _terminal_lifecycle_rx) = std::sync::mpsc::sync_channel(16);

        let h1 = {
            let (ring, counters, out_tx) =
                (Arc::clone(&ring), Arc::clone(&counters), out_tx.clone());
            let spec = spec.clone();
            std::thread::spawn(move || {
                run_output_pump(
                    spec,
                    ring,
                    counters,
                    dev_prod,
                    far_prod,
                    out_tx,
                    terminal_lifecycle_tx,
                )
            })
        };
        let h2 = {
            let (ring, counters) = (Arc::clone(&ring), Arc::clone(&counters));
            let spec = spec.clone();
            std::thread::spawn(move || {
                run_capture_pump(
                    spec,
                    ring,
                    counters,
                    in_cons,
                    far_cons,
                    Box::new(NoneAec),
                    None, // no detector: frames ship straight to out_tx
                    out_tx,
                )
            })
        };

        // Utterance 1: 100 ms of tone, complete.
        ring.begin(1);
        ring.push(1, &vec![1000i16; 1600]);
        ring.finish(1);
        // "Device": drain the device ring like a sound card would.
        let start = std::time::Instant::now();
        let mut sink = [0f32; 512];
        let mut drained = 0usize;
        while drained < 1600 && start.elapsed() < Duration::from_secs(2) {
            let n = dev_cons.pop_slice(&mut sink);
            counters
                .samples_played
                .fetch_add(n as u64, Ordering::Relaxed);
            drained += n;
            std::thread::sleep(Duration::from_millis(2));
        }
        assert_eq!(drained, 1600, "all queued audio reaches the device ring");

        // Push mic audio → expect 20 ms frames on the wire.
        for _ in 0..10 {
            in_prod.push_slice(&[0.25f32; 320]);
            std::thread::sleep(Duration::from_millis(5));
        }

        // Utterance 2 gets flushed before the device drains it.
        ring.begin(2);
        ring.push(2, &vec![2000i16; 16_000]);
        ring.finish(2);
        std::thread::sleep(Duration::from_millis(30));
        counters.flush_epoch.fetch_add(1, Ordering::Relaxed);
        ring.flush();
        // Fake device honors flush like the real callback does.
        dev_cons.clear();
        std::thread::sleep(Duration::from_millis(100));

        counters.run.store(false, Ordering::Relaxed);
        h1.join().unwrap();
        h2.join().unwrap();

        let mut got_played_1 = false;
        let mut got_played_2 = false;
        let mut got_frames = 0;
        for msg in terminal_rx
            .try_iter()
            .chain(control_rx.try_iter())
            .chain(realtime_rx.try_iter())
        {
            match msg[4] {
                crate::protocol::MSG_FRAME => got_frames += 1,
                crate::protocol::MSG_CONTROL => {
                    let v: serde_json::Value = serde_json::from_slice(&msg[5..]).unwrap();
                    if v["t"] == "played" && v["id"] == 1 {
                        got_played_1 = true;
                    }
                    if v["t"] == "played" && v["id"] == 2 {
                        got_played_2 = true;
                    }
                }
                other => panic!("unexpected message type {other}"),
            }
        }
        assert!(got_played_1, "completed utterance reports played");
        assert!(!got_played_2, "flushed utterance must never report played");
        assert!(got_frames >= 8, "mic frames shipped, got {got_frames}");
        assert_eq!(ring.depth_samples(), 0);
    }
}
