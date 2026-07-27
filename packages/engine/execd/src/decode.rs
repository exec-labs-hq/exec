//! Playback decoding — turns `play` audio chunks into ring-ready PCM.
//!
//! What: a worker that takes utterances (id + format + a stream of byte
//! chunks), decodes MP3 via symphonia or passes raw PCM through, converts
//! everything to 16 kHz mono s16le, and pushes it into the output ring.
//! Why: TTS providers ship MP3 (ElevenLabs) or raw PCM (OpenAI); the core
//! forwards whatever it got and the engine owns making it playable.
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
use crate::resample::{downmix_to_mono, f32_to_i16, StreamResampler};
use crate::ring::OutputRing;
use std::io::{Read, Seek, SeekFrom};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError, SyncSender};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use symphonia::core::audio::SampleBuffer;
use symphonia::core::codecs::DecoderOptions;
use symphonia::core::errors::Error as SymError;
use symphonia::core::formats::FormatOptions;
use symphonia::core::io::{MediaSource, MediaSourceStream};
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;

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
/// shutdown). Runs on its own thread — decoding MP3 must never delay the
/// audio pumps or the control loop. Only `counters.flush_epoch` is read
/// from the shared state.
pub fn run_decoder(
    jobs: Receiver<PlayJob>,
    ring: Arc<OutputRing>,
    counters: Arc<Counters>,
    errors: SyncSender<String>,
) {
    while let Ok(job) = jobs.recv() {
        if counters.flush_epoch.load(Ordering::Relaxed) != job.generation {
            continue; // flushed while waiting in line — skip untouched
        }
        let id = job.id;
        let generation = job.generation;
        let completed = match job.format {
            PlayFormat::Pcm16k => decode_pcm(job, &ring, &counters.flush_epoch),
            PlayFormat::Mp3 => match decode_mp3(job, &ring, &counters) {
                Ok(done) => done,
                Err(e) => {
                    // A bad MP3 must not kill the engine: report and finish
                    // the utterance so the core's play() still resolves.
                    let _ = errors.send(format!("utterance {id}: {e}"));
                    true
                }
            },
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

// --- MP3 path ---------------------------------------------------------------

/// Adapts the chunk channel into the blocking byte stream symphonia reads.
/// Reports end-of-file both on a real `play_end` (channel closed) and on
/// flush — EOF is the cleanest way to make symphonia unwind promptly.
struct ChunkReader {
    /// Mutex only because symphonia's MediaSource trait demands Sync (usable
    /// from several threads); the decoder is the sole reader in practice,
    /// so the lock is never contended.
    rx: Mutex<Receiver<Vec<u8>>>,
    current: Vec<u8>,
    pos: usize,
    /// Shared pointer (`Arc` = one value, many owners) to the engine-wide
    /// counters, so a blocked read can notice a barge-in via `flush_epoch`.
    counters: Arc<Counters>,
    generation: u64,
}

impl Read for ChunkReader {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        loop {
            if self.pos < self.current.len() {
                let n = buf.len().min(self.current.len() - self.pos);
                buf[..n].copy_from_slice(&self.current[self.pos..self.pos + n]);
                self.pos += n;
                return Ok(n);
            }
            if self.counters.flush_epoch.load(Ordering::Relaxed) != self.generation {
                return Ok(0); // flushed: pretend the stream ended
            }
            match self.rx.lock().unwrap().recv_timeout(FLUSH_POLL) {
                Ok(chunk) => {
                    self.current = chunk;
                    self.pos = 0;
                }
                Err(RecvTimeoutError::Timeout) => continue, // re-check flush
                Err(RecvTimeoutError::Disconnected) => return Ok(0),
            }
        }
    }
}

impl Seek for ChunkReader {
    fn seek(&mut self, _pos: SeekFrom) -> std::io::Result<u64> {
        // Live streams cannot rewind; symphonia respects is_seekable=false
        // and never calls this in practice.
        Err(std::io::Error::new(
            std::io::ErrorKind::Unsupported,
            "chunk stream is not seekable",
        ))
    }
}

impl MediaSource for ChunkReader {
    fn is_seekable(&self) -> bool {
        false
    }
    fn byte_len(&self) -> Option<u64> {
        None // length unknown while streaming
    }
}

/// Streaming MP3 decode: probe the container, then decode packet by packet,
/// downmixing + resampling each one straight into the ring so playback can
/// begin while later chunks are still arriving over the network.
/// Returns Ok(true) if the utterance fully decoded, Ok(false) if flushed.
fn decode_mp3(job: PlayJob, ring: &OutputRing, counters: &Arc<Counters>) -> Result<bool, String> {
    let generation = job.generation;
    let flush_epoch = &counters.flush_epoch;
    let reader = ChunkReader {
        rx: Mutex::new(job.chunks),
        current: Vec::new(),
        pos: 0,
        counters: Arc::clone(counters),
        generation,
    };
    let mss = MediaSourceStream::new(Box::new(reader), Default::default());
    let mut hint = Hint::new();
    hint.with_extension("mp3");
    let probed = symphonia::default::get_probe()
        .format(
            &hint,
            mss,
            &FormatOptions::default(),
            &MetadataOptions::default(),
        )
        .map_err(|e| format!("mp3 probe failed: {e}"))?;
    let mut format = probed.format;
    let track = format
        .default_track()
        .ok_or("mp3 stream has no audio track")?;
    let track_id = track.id;
    let mut decoder = symphonia::default::get_codecs()
        .make(&track.codec_params, &DecoderOptions::default())
        .map_err(|e| format!("mp3 decoder init failed: {e}"))?;

    // Created lazily on the first decoded packet, when the real sample rate
    // and channel count are known (TTS MP3s are typically 44.1 kHz).
    let mut resampler: Option<(StreamResampler, usize)> = None;
    let mut sample_buf: Option<SampleBuffer<f32>> = None;
    let mut mono = Vec::with_capacity(4096);
    let mut at_16k = Vec::with_capacity(4096);
    let mut pcm = Vec::with_capacity(4096);

    loop {
        if flush_epoch.load(Ordering::Relaxed) != generation {
            return Ok(false);
        }
        let packet = match format.next_packet() {
            Ok(p) => p,
            // UnexpectedEof = normal end of a live stream (play_end/flush).
            Err(SymError::IoError(e)) if e.kind() == std::io::ErrorKind::UnexpectedEof => break,
            Err(SymError::ResetRequired) => break, // stream params changed mid-flight: treat as end
            Err(e) => return Err(format!("mp3 read failed: {e}")),
        };
        if packet.track_id() != track_id {
            continue;
        }
        let decoded = match decoder.decode(&packet) {
            Ok(d) => d,
            // A corrupt frame (e.g. a chunk boundary hit a bad spot) is
            // skippable; losing 26 ms beats killing the whole utterance.
            Err(SymError::DecodeError(_)) => continue,
            Err(SymError::IoError(e)) if e.kind() == std::io::ErrorKind::UnexpectedEof => break,
            Err(e) => return Err(format!("mp3 decode failed: {e}")),
        };
        let spec = *decoded.spec();
        let (rs, channels) = resampler.get_or_insert_with(|| {
            (
                StreamResampler::new(spec.rate, crate::protocol::SAMPLE_RATE),
                spec.channels.count(),
            )
        });
        let buf = sample_buf
            .get_or_insert_with(|| SampleBuffer::<f32>::new(decoded.capacity() as u64, spec));
        buf.copy_interleaved_ref(decoded);
        mono.clear();
        downmix_to_mono(buf.samples(), *channels, &mut mono);
        at_16k.clear();
        rs.process(&mono, &mut at_16k);
        pcm.clear();
        f32_to_i16(&at_16k, &mut pcm);
        ring.push(job.id, &pcm);
    }
    if flush_epoch.load(Ordering::Relaxed) != generation {
        return Ok(false);
    }
    // Drain the resampler's ~2 ms internal tail so the utterance does not
    // end a syllable early.
    if let Some((rs, _)) = resampler.as_mut() {
        at_16k.clear();
        rs.finish(&mut at_16k);
        pcm.clear();
        f32_to_i16(&at_16k, &mut pcm);
        ring.push(job.id, &pcm);
    }
    Ok(true)
}

// --- tests ----------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;

    fn spawn_worker(
        ring: &Arc<OutputRing>,
        counters: &Arc<Counters>,
    ) -> (
        mpsc::SyncSender<PlayJob>,
        Receiver<String>,
        std::thread::JoinHandle<()>,
    ) {
        let (job_tx, job_rx) = mpsc::sync_channel(16);
        let (err_tx, err_rx) = mpsc::sync_channel(16);
        let ring2 = Arc::clone(ring);
        let counters2 = Arc::clone(counters);
        let handle = std::thread::spawn(move || run_decoder(job_rx, ring2, counters2, err_tx));
        (job_tx, err_rx, handle)
    }

    #[test]
    fn pcm_passthrough_handles_split_samples_and_finishes() {
        let ring = Arc::new(OutputRing::new());
        let counters = Arc::new(Counters::new());
        let (jobs, _errs, worker) = spawn_worker(&ring, &counters);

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
    fn flush_mid_stream_kills_utterance_without_finish() {
        let ring = Arc::new(OutputRing::new());
        let counters = Arc::new(Counters::new());
        let (jobs, _errs, worker) = spawn_worker(&ring, &counters);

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
        let (jobs, _errs, worker) = spawn_worker(&ring, &counters);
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

    #[test]
    fn bad_mp3_reports_error_but_still_completes() {
        let ring = Arc::new(OutputRing::new());
        let counters = Arc::new(Counters::new());
        let (jobs, errs, worker) = spawn_worker(&ring, &counters);
        let (chunk_tx, chunk_rx) = mpsc::channel();
        ring.begin(9);
        jobs.send(PlayJob {
            id: 9,
            format: PlayFormat::Mp3,
            chunks: chunk_rx,
            generation: 0,
        })
        .unwrap();
        chunk_tx
            .send(b"definitely not an mp3 file".to_vec())
            .unwrap();
        drop(chunk_tx);
        drop(jobs);
        worker.join().unwrap();
        let err = errs.try_recv().expect("an error should be reported");
        assert!(err.contains("utterance 9"), "got: {err}");
        // The utterance still resolves so the core's play() is not stranded.
        assert_eq!(ring.take_finished(), vec![9]);
    }
}
