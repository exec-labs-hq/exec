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
use crate::protocol::PlayFormat;
use crate::resample::{f32_to_i16, i16_to_f32, StreamResampler};
use crate::ring::OutputRing;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError};
use std::sync::Arc;
use std::time::Duration;

/// How often blocked chunk-waits re-check the flush counter. Bounds how
/// stale a decode can run after a flush: well under barge-in's 150 ms budget.
const FLUSH_POLL: Duration = Duration::from_millis(25);

/// One utterance to decode and enqueue for playback.
pub struct PlayJob {
    /// Utterance id from `play_begin`, used to tag ring segments.
    pub id: u32,
    /// Audio encoding of the incoming chunks.
    pub format: PlayFormat,
    /// Byte chunks streamed from the core; channel close = `play_end`.
    pub chunks: Receiver<Vec<u8>>,
    /// Flush-counter value when the job was created. If the shared counter
    /// has moved past this, the job is already dead.
    pub generation: u64,
}

/// Worker entry point: decode jobs until the job channel closes (engine
/// shutdown). Runs on its own thread so chunk pairing/resampling never delay
/// the audio pumps or the control loop. Only `counters.flush_epoch` is read
/// from the shared state.
pub fn run_decoder(jobs: Receiver<PlayJob>, ring: Arc<OutputRing>, counters: Arc<Counters>) {
    while let Ok(job) = jobs.recv() {
        if counters.flush_epoch.load(Ordering::Relaxed) != job.generation {
            continue; // flushed while waiting in line — skip untouched
        }
        let id = job.id;
        let generation = job.generation;
        let completed = match job.format {
            PlayFormat::Pcm16k => decode_pcm(job, &ring, &counters.flush_epoch),
            PlayFormat::Pcm24k => decode_pcm_resampled(job, &ring, &counters.flush_epoch, 24_000),
        };
        if completed && counters.flush_epoch.load(Ordering::Relaxed) == generation {
            ring.finish(id); // all audio queued → ring will report "played"
        }
    }
}

// --- raw PCM path -----------------------------------------------------------

/// Pass-through for `pcm16k`: bytes are already wire-format PCM. Only two
/// jobs here: pair bytes into i16 samples (a chunk may split a sample across
/// a boundary) and keep checking for flush. Returns false if flushed.
fn decode_pcm(job: PlayJob, ring: &OutputRing, flush_epoch: &AtomicU64) -> bool {
    let mut carry: Option<u8> = None; // low byte of a sample split across chunks
    let mut samples: Vec<i16> = Vec::with_capacity(4096);
    loop {
        match job.chunks.recv_timeout(FLUSH_POLL) {
            Ok(chunk) => {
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
                let pairs = bytes.chunks_exact(2);
                if let [low] = pairs.remainder() {
                    carry = Some(*low);
                }
                samples.extend(pairs.map(|p| i16::from_le_bytes([p[0], p[1]])));
                ring.push(job.id, &samples);
            }
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => return true, // play_end
        }
        if flush_epoch.load(Ordering::Relaxed) != job.generation {
            return false; // barge-in killed this utterance mid-stream
        }
    }
}

/// Raw PCM at a source rate that differs from the wire rate (e.g. the 24 kHz
/// realtime downlink). Same byte-pairing and flush handling as `decode_pcm`,
/// but each block is resampled `src_hz -> SAMPLE_RATE` before it reaches the
/// ring, so exec-audiod owns the resample rather than the core. Returns false if
/// flushed.
fn decode_pcm_resampled(
    job: PlayJob,
    ring: &OutputRing,
    flush_epoch: &AtomicU64,
    src_hz: u32,
) -> bool {
    let mut resampler = StreamResampler::new(src_hz, crate::protocol::SAMPLE_RATE);
    let mut carry: Option<u8> = None;
    let mut samples: Vec<i16> = Vec::with_capacity(4096);
    let mut as_f32: Vec<f32> = Vec::with_capacity(4096);
    let mut resampled: Vec<f32> = Vec::with_capacity(4096);
    let mut out: Vec<i16> = Vec::with_capacity(4096);
    loop {
        match job.chunks.recv_timeout(FLUSH_POLL) {
            Ok(chunk) => {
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
                let pairs = bytes.chunks_exact(2);
                if let [low] = pairs.remainder() {
                    carry = Some(*low);
                }
                samples.extend(pairs.map(|p| i16::from_le_bytes([p[0], p[1]])));
                as_f32.clear();
                i16_to_f32(&samples, &mut as_f32);
                resampled.clear();
                resampler.process(&as_f32, &mut resampled);
                out.clear();
                f32_to_i16(&resampled, &mut out);
                ring.push(job.id, &out);
            }
            Err(RecvTimeoutError::Timeout) => {}
            Err(RecvTimeoutError::Disconnected) => {
                // play_end: drain the resampler tail so the final syllable is
                // not clipped, then finish.
                resampled.clear();
                resampler.finish(&mut resampled);
                out.clear();
                f32_to_i16(&resampled, &mut out);
                ring.push(job.id, &out);
                return true;
            }
        }
        if flush_epoch.load(Ordering::Relaxed) != job.generation {
            return false;
        }
    }
}

// --- tests ----------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;

    fn spawn_worker(
        ring: &Arc<OutputRing>,
        counters: &Arc<Counters>,
    ) -> (mpsc::SyncSender<PlayJob>, std::thread::JoinHandle<()>) {
        let (job_tx, job_rx) = mpsc::sync_channel(16);
        let ring2 = Arc::clone(ring);
        let counters2 = Arc::clone(counters);
        let handle = std::thread::spawn(move || run_decoder(job_rx, ring2, counters2));
        (job_tx, handle)
    }

    #[test]
    fn pcm_passthrough_handles_split_samples_and_finishes() {
        let ring = Arc::new(OutputRing::new());
        let counters = Arc::new(Counters::new());
        let (jobs, worker) = spawn_worker(&ring, &counters);

        let (chunk_tx, chunk_rx) = mpsc::channel();
        ring.begin(1);
        jobs.send(PlayJob {
            id: 1,
            format: PlayFormat::Pcm16k,
            chunks: chunk_rx,
            generation: 0,
        })
        .unwrap();

        // Samples 100, 200, 300 as s16le, split awkwardly across chunks so
        // one sample straddles a boundary.
        let bytes: Vec<u8> = [100i16, 200, 300]
            .iter()
            .flat_map(|s| s.to_le_bytes())
            .collect();
        chunk_tx.send(bytes[..3].to_vec()).unwrap();
        chunk_tx.send(bytes[3..].to_vec()).unwrap();
        drop(chunk_tx); // play_end

        drop(jobs); // shutdown after this job
        worker.join().unwrap();

        let mut buf = [0i16; 8];
        assert_eq!(ring.pull(&mut buf), 3);
        assert_eq!(&buf[..3], &[100, 200, 300]);
        assert_eq!(ring.take_finished(), vec![1]);
    }

    #[test]
    fn pcm24k_downlink_is_resampled_to_the_wire_rate_and_finishes() {
        // The realtime model emits 24 kHz PCM; exec-audiod resamples to 16 kHz. A
        // 24000-sample block (1 s) must land as ~16000 samples (2:3 ratio).
        let ring = Arc::new(OutputRing::new());
        let counters = Arc::new(Counters::new());
        let (jobs, worker) = spawn_worker(&ring, &counters);

        let (chunk_tx, chunk_rx) = mpsc::channel();
        ring.begin(7);
        jobs.send(PlayJob {
            id: 7,
            format: PlayFormat::Pcm24k,
            chunks: chunk_rx,
            generation: 0,
        })
        .unwrap();

        // 24000 samples of a low-frequency tone (well below Nyquist so the
        // resample is clean), streamed as s16le bytes.
        let samples: Vec<i16> = (0..24_000)
            .map(|i| ((i as f32 / 24_000.0 * 50.0 * std::f32::consts::TAU).sin() * 8000.0) as i16)
            .collect();
        let bytes: Vec<u8> = samples.iter().flat_map(|s| s.to_le_bytes()).collect();
        chunk_tx.send(bytes).unwrap();
        drop(chunk_tx); // play_end
        drop(jobs);
        worker.join().unwrap();

        let mut total = 0usize;
        let mut buf = [0i16; 4096];
        loop {
            let n = ring.pull(&mut buf);
            if n == 0 {
                break;
            }
            total += n;
        }
        // 24000 @ 24k -> ~16000 @ 16k. Allow a small tolerance for the
        // resampler's transient tail.
        assert!(
            (15_500..=16_500).contains(&total),
            "expected ~16000 wire samples, got {total}"
        );
        assert_eq!(ring.take_finished(), vec![7]);
    }

    #[test]
    fn flush_mid_stream_kills_utterance_without_finish() {
        let ring = Arc::new(OutputRing::new());
        let counters = Arc::new(Counters::new());
        let (jobs, worker) = spawn_worker(&ring, &counters);

        let (chunk_tx, chunk_rx) = mpsc::channel();
        ring.begin(7);
        jobs.send(PlayJob {
            id: 7,
            format: PlayFormat::Pcm16k,
            chunks: chunk_rx,
            generation: 0,
        })
        .unwrap();
        chunk_tx.send(vec![0u8; 640]).unwrap();

        // Barge-in: bump the flush counter, flush the ring, then end chunks.
        counters.flush_epoch.fetch_add(1, Ordering::Relaxed);
        ring.flush();
        drop(chunk_tx);

        drop(jobs);
        worker.join().unwrap();
        assert!(ring.take_finished().is_empty(), "killed → never finished");
        assert_eq!(ring.depth_samples(), 0);
    }

    #[test]
    fn stale_queued_job_is_skipped_entirely() {
        let ring = Arc::new(OutputRing::new());
        let counters = Arc::new(Counters::new());
        counters.flush_epoch.store(5, Ordering::Relaxed);
        let (jobs, worker) = spawn_worker(&ring, &counters);
        let (chunk_tx, chunk_rx) = mpsc::channel();
        chunk_tx.send(vec![1u8, 0, 2, 0]).unwrap();
        drop(chunk_tx);
        jobs.send(PlayJob {
            id: 3,
            format: PlayFormat::Pcm16k,
            chunks: chunk_rx,
            generation: 4, // older than the current counter → dead on arrival
        })
        .unwrap();
        drop(jobs);
        worker.join().unwrap();
        assert_eq!(ring.depth_samples(), 0);
        assert!(ring.take_finished().is_empty());
    }
}
