//! Playback decoding — turns `play` audio chunks into ring-ready PCM.
//!
//! What: a worker that takes utterances (id + format + a stream of byte
//! chunks), passes raw PCM through or resamples realtime 24 kHz PCM, and
//! pushes 16 kHz mono s16le into the output ring.
//! Why: realtime hosts now emit PCM directly; exec-audiod owns the small sample-rate
//! conversion needed for playback.
//! Data flow: `control loop → PlayJob{chunks} → decode/resample →
//! OutputRing.push()/finish()`.
//!
//! Plain English: one worker sits in a loop taking "speak this" jobs, in
//! order. Each job's audio arrives in pieces through a small pipe while
//! the worker is already decoding — playback starts before the whole file
//! has arrived. A shared "flush counter" number is checked constantly;
//! when the control side bumps it (barge-in), the worker abandons whatever
//! it is chewing on mid-bite and skips every stale job still in line.
//! Abandoned utterances are never marked finished, so they never produce
//! a "played" receipt.

use crate::duplex::Counters;
use crate::protocol::{encode_control_out, ControlOut, PlayFormat, PlayIdentity};
use crate::resample::{f32_to_i16, i16_to_f32, StreamResampler};
use crate::ring::{OutputRing, PushOutcome};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError};
use std::sync::Arc;
use std::time::{Duration, Instant};

/// How often blocked chunk-waits re-check the flush counter. Bounds how
/// stale a decode can run after a flush: well under barge-in's 150 ms budget.
const FLUSH_POLL: Duration = Duration::from_millis(25);
/// Only the decoder worker waits; device callbacks keep their lock-free path.
const OUTPUT_POLL: Duration = Duration::from_millis(5);
/// A stuck output must settle even when a continuous source never sends EOF.
const OUTPUT_STALL: Duration = Duration::from_secs(2);

/// One utterance to decode and enqueue for playback.
pub struct PlayJob {
    /// Identity from `play_begin`, used to tag ring segments and terminals.
    pub play: PlayIdentity,
    /// Audio encoding of the incoming chunks.
    pub format: PlayFormat,
    /// Byte chunks streamed from the core; channel close = `play_end`.
    pub chunks: Receiver<Vec<u8>>,
    /// Flush-counter value when the job was created. If the shared counter
    /// has moved past this, the job is already dead.
    pub flush_generation: u64,
    /// True when input saturation or stalled output made the source incomplete.
    /// This differs from a normal `play_end` sender drop on the same channel.
    pub cancelled: Arc<AtomicBool>,
}

/// Worker entry point: decode jobs until the job channel closes (engine
/// shutdown). Runs on its own thread so chunk pairing/resampling never delay
/// the audio pumps or the control loop. Flush and shutdown are checked while
/// waiting for decoded PCM capacity.
pub fn run_decoder(
    jobs: Receiver<PlayJob>,
    ring: Arc<OutputRing>,
    counters: Arc<Counters>,
    out_tx: crate::output::Outbox,
) {
    while let Ok(job) = jobs.recv() {
        if counters.flush_epoch.load(Ordering::Relaxed) != job.flush_generation {
            continue; // flushed while waiting in line — skip untouched
        }
        let play = job.play;
        let flush_generation = job.flush_generation;
        let result = match job.format {
            PlayFormat::Pcm16k => decode_pcm(job, &ring, &counters),
            PlayFormat::Pcm24k => decode_pcm_resampled(job, &ring, &counters, 24_000),
        };
        if counters.flush_epoch.load(Ordering::Relaxed) != flush_generation {
            continue;
        }
        match result {
            DecodeResult::Completed => ring.finish(play),
            DecodeResult::Stalled => {
                let _ = out_tx.send_terminal(encode_control_out(&ControlOut::Error {
                    message: format!("utterance {} exceeded the playback buffer", play.id),
                    play: Some(play),
                }));
                // Retire only after the terminal lane accepted the error.
                ring.abort(play);
            }
            DecodeResult::Cancelled => ring.abort(play),
            DecodeResult::Flushed => {}
        }
    }
}

enum DecodeResult {
    Completed,
    Stalled,
    Cancelled,
    Flushed,
}

fn claim_stall(job: &PlayJob) -> DecodeResult {
    if job
        .cancelled
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_ok()
    {
        DecodeResult::Stalled
    } else {
        DecodeResult::Cancelled
    }
}

/// The decoder is the sole PCM producer. Between capacity and push, the pump
/// can only free space; flush removes registration so push cannot resurrect it.
/// Keep at most the current decoded block while bounded chunk pipes back up.
fn push_pcm(
    job: &PlayJob,
    ring: &OutputRing,
    counters: &Counters,
    mut pcm: &[i16],
) -> Result<(), DecodeResult> {
    let mut progressed = Instant::now();
    while !pcm.is_empty() {
        if !counters.run.load(Ordering::Relaxed) || job.cancelled.load(Ordering::Acquire) {
            return Err(DecodeResult::Cancelled);
        }
        if counters.flush_epoch.load(Ordering::Relaxed) != job.flush_generation {
            return Err(DecodeResult::Flushed);
        }
        let count = pcm.len().min(ring.available_samples());
        if count > 0 {
            match ring.push(job.play, &pcm[..count]) {
                PushOutcome::Queued => {
                    pcm = &pcm[count..];
                    progressed = Instant::now();
                    continue;
                }
                PushOutcome::Ignored => return Err(DecodeResult::Flushed),
                PushOutcome::Truncated => return Err(claim_stall(job)),
            }
        }
        if progressed.elapsed() >= OUTPUT_STALL {
            // Control must ignore late chunks while terminal retirement catches up.
            return Err(claim_stall(job));
        }
        std::thread::sleep(OUTPUT_POLL);
    }
    Ok(())
}

// --- raw PCM path -----------------------------------------------------------

/// Pass-through for `pcm16k`: bytes are already wire-format PCM. Only two
/// jobs here: pair bytes into i16 samples (a chunk may split a sample across
/// a boundary) and keep checking for flush.
fn decode_pcm(job: PlayJob, ring: &OutputRing, counters: &Counters) -> DecodeResult {
    let flush_epoch = &counters.flush_epoch;
    let mut carry: Option<u8> = None; // low byte of a sample split across chunks
    let mut samples: Vec<i16> = Vec::with_capacity(4096);
    loop {
        if job.cancelled.load(Ordering::Acquire) {
            return DecodeResult::Cancelled;
        }
        match job.chunks.recv_timeout(FLUSH_POLL) {
            Ok(chunk) => {
                if job.cancelled.load(Ordering::Acquire) {
                    return DecodeResult::Cancelled;
                }
                samples.clear();
                let mut bytes = chunk.as_slice();
                if let Some(low) = carry.take() {
                    if bytes.is_empty() {
                        carry = Some(low);
                        continue;
                    }
                    samples.push(i16::from_le_bytes([low, bytes[0]]));
                    bytes = &bytes[1..];
                }
                let (pairs, remainder) = bytes.as_chunks::<2>();
                if let [low] = remainder {
                    carry = Some(*low);
                }
                samples.extend(pairs.iter().map(|p| i16::from_le_bytes(*p)));
                if let Err(result) = push_pcm(&job, ring, counters, &samples) {
                    return result;
                }
            }
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => {
                if job.cancelled.load(Ordering::Acquire) {
                    return DecodeResult::Cancelled;
                }
                return DecodeResult::Completed;
            }
        }
        if flush_epoch.load(Ordering::Relaxed) != job.flush_generation {
            return DecodeResult::Flushed; // barge-in killed this utterance mid-stream
        }
    }
}

/// Raw PCM at a source rate that differs from the wire rate (e.g. the 24 kHz
/// realtime downlink). Same byte-pairing and flush handling as `decode_pcm`,
/// but each block is resampled `src_hz -> SAMPLE_RATE` before it reaches the
/// ring, so exec-audiod owns the resample rather than the core.
fn decode_pcm_resampled(
    job: PlayJob,
    ring: &OutputRing,
    counters: &Counters,
    src_hz: u32,
) -> DecodeResult {
    let flush_epoch = &counters.flush_epoch;
    let mut resampler = StreamResampler::new(src_hz, crate::protocol::SAMPLE_RATE);
    let mut carry: Option<u8> = None;
    let mut samples: Vec<i16> = Vec::with_capacity(4096);
    let mut as_f32: Vec<f32> = Vec::with_capacity(4096);
    let mut resampled: Vec<f32> = Vec::with_capacity(4096);
    let mut out: Vec<i16> = Vec::with_capacity(4096);
    loop {
        if job.cancelled.load(Ordering::Acquire) {
            return DecodeResult::Cancelled;
        }
        match job.chunks.recv_timeout(FLUSH_POLL) {
            Ok(chunk) => {
                if job.cancelled.load(Ordering::Acquire) {
                    return DecodeResult::Cancelled;
                }
                samples.clear();
                let mut bytes = chunk.as_slice();
                if let Some(low) = carry.take() {
                    if bytes.is_empty() {
                        carry = Some(low);
                        continue;
                    }
                    samples.push(i16::from_le_bytes([low, bytes[0]]));
                    bytes = &bytes[1..];
                }
                let (pairs, remainder) = bytes.as_chunks::<2>();
                if let [low] = remainder {
                    carry = Some(*low);
                }
                samples.extend(pairs.iter().map(|p| i16::from_le_bytes(*p)));
                as_f32.clear();
                i16_to_f32(&samples, &mut as_f32);
                resampled.clear();
                resampler.process(&as_f32, &mut resampled);
                out.clear();
                f32_to_i16(&resampled, &mut out);
                if let Err(result) = push_pcm(&job, ring, counters, &out) {
                    return result;
                }
            }
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => {
                if job.cancelled.load(Ordering::Acquire) {
                    return DecodeResult::Cancelled;
                }
                // play_end: drain the resampler tail so the final syllable is
                // not clipped, then finish.
                resampled.clear();
                resampler.finish(&mut resampled);
                out.clear();
                f32_to_i16(&resampled, &mut out);
                return match push_pcm(&job, ring, counters, &out) {
                    Ok(()) => DecodeResult::Completed,
                    Err(result) => result,
                };
            }
        }
        if flush_epoch.load(Ordering::Relaxed) != job.flush_generation {
            return DecodeResult::Flushed;
        }
    }
}

// --- tests ----------------------------------------------------------------

#[cfg(test)]
#[path = "decode_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "decode_stream_tests.rs"]
mod stream_tests;
