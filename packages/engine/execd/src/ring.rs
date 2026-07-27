//! Flushable output ring — the queue of decoded speech waiting to play.
//!
//! What: holds 16 kHz mono PCM per utterance, in play order, between the
//! decoder and the output pump. Tracks exactly when each utterance's final
//! sample has been handed onward, and forgets everything instantly on flush.
//! Why: barge-in. When the user talks over Exec, `flush` must kill all queued
//! speech *now*; the buffers closer to the device stay small (≤ ~50 ms device
//! ring, dropped by the speaker callback on flush, + ~15 ms OS buffer — see
//! `duplex.rs`), so silence is near-immediate.
//! Data flow: `decode.rs push()/finish() → OutputRing → duplex.rs pull()`.
//!
//! Plain English: this is a waiting line of sound, guarded by a single door
//! lock so only one thread rummages in it at a time (never an audio-hardware
//! thread — those use separate lock-free buffers). The decoder drops labelled
//! batches of sound in the back; the playback pump takes sound out the front.
//! Each label is an utterance id. When the last drop of an utterance leaves
//! the line, its id goes on a "finished" list the pump collects, which is how
//! the core eventually hears "played". Flush empties the whole line on the
//! spot, and anything emptied that way is never reported as finished.

use std::collections::{HashMap, VecDeque};
use std::sync::Mutex;

/// One contiguous run of PCM belonging to a single utterance.
struct Segment {
    id: u32,
    data: Vec<i16>,
    /// Read position inside `data`; samples before it are already pulled.
    pos: usize,
}

/// Everything the ring knows, guarded by one mutex (see module docs — only
/// pump/decoder/control threads lock it, never real-time audio callbacks).
struct Inner {
    /// FIFO of PCM runs across utterances, oldest first.
    segs: VecDeque<Segment>,
    /// Per-utterance samples still queued in `segs`. An entry exists from
    /// `begin` until the utterance completes or is flushed.
    queued: HashMap<u32, usize>,
    /// Utterance ids whose `finish` (play_end) has been seen.
    ended: HashMap<u32, ()>,
    /// Ids fully pulled AND ended — awaiting `take_finished`.
    done: Vec<u32>,
    /// Total samples queued (fast depth for metrics / pacing).
    total: usize,
}

/// Thread-safe flushable queue of utterance-tagged PCM. See module docs.
pub struct OutputRing {
    inner: Mutex<Inner>,
}

impl Default for OutputRing {
    fn default() -> Self {
        Self::new()
    }
}

impl OutputRing {
    /// Create an empty ring.
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(Inner {
                segs: VecDeque::new(),
                queued: HashMap::new(),
                ended: HashMap::new(),
                done: Vec::new(),
                total: 0,
            }),
        }
    }

    /// Register an utterance (on `play_begin`). Makes a zero-chunk utterance
    /// still complete correctly: begin + finish with no audio → `played`.
    pub fn begin(&self, id: u32) {
        let mut g = self.inner.lock().unwrap();
        g.queued.entry(id).or_insert(0);
    }

    /// Append decoded PCM for `id`. Order of calls is play order. Only ids
    /// currently registered (via `begin`, not yet completed or flushed) may
    /// queue audio.
    pub fn push(&self, id: u32, pcm: &[i16]) {
        if pcm.is_empty() {
            return;
        }
        let mut g = self.inner.lock().unwrap();
        // Audio after play_end is a protocol violation — drop it rather than
        // let it corrupt the finished bookkeeping.
        if g.ended.contains_key(&id) {
            return;
        }
        // Unregistered id = the utterance was flushed (or never begun): a
        // decoder that already had this chunk in hand when the flush landed
        // must not resurrect it, or 20 ms of stale speech would survive
        // barge-in. Dropping here is what makes `flush` race-free.
        let Some(queued) = g.queued.get_mut(&id) else {
            return;
        };
        *queued += pcm.len();
        g.total += pcm.len();
        g.segs.push_back(Segment {
            id,
            data: pcm.to_vec(),
            pos: 0,
        });
    }

    /// Mark that no more PCM will arrive for `id` (decoder saw play_end).
    /// If everything already left the ring, the id completes immediately.
    pub fn finish(&self, id: u32) {
        let mut g = self.inner.lock().unwrap();
        match g.queued.get(&id) {
            // Unknown id: flushed already — never report it finished.
            None => {}
            Some(0) => {
                g.queued.remove(&id);
                g.done.push(id);
            }
            Some(_) => {
                g.ended.insert(id, ());
            }
        }
    }

    /// Pull up to `buf.len()` samples of the oldest queued audio into `buf`.
    /// Returns how many samples were written. Utterances whose final sample
    /// leaves here (and that are already `finish`ed) move to the done list.
    pub fn pull(&self, buf: &mut [i16]) -> usize {
        let mut g = self.inner.lock().unwrap();
        let mut written = 0;
        while written < buf.len() {
            let Some(seg) = g.segs.front_mut() else { break };
            let take = (buf.len() - written).min(seg.data.len() - seg.pos);
            buf[written..written + take].copy_from_slice(&seg.data[seg.pos..seg.pos + take]);
            seg.pos += take;
            written += take;
            let id = seg.id;
            let seg_empty = seg.pos == seg.data.len();
            if seg_empty {
                g.segs.pop_front();
            }
            g.total -= take;
            if let Some(remaining) = g.queued.get_mut(&id) {
                *remaining -= take;
                if *remaining == 0 && g.ended.contains_key(&id) {
                    g.queued.remove(&id);
                    g.ended.remove(&id);
                    g.done.push(id);
                }
            }
        }
        written
    }

    /// Collect ids whose final sample has been pulled since the last call.
    /// The output pump turns these into `played` messages once the samples
    /// have actually left to the device (see duplex.rs deadline logic).
    pub fn take_finished(&self) -> Vec<u32> {
        let mut g = self.inner.lock().unwrap();
        std::mem::take(&mut g.done)
    }

    /// Barge-in: drop every queued sample and forget every in-flight
    /// utterance. Ids killed here never appear in `take_finished` — that is
    /// the "killed utterances never get played" guarantee.
    pub fn flush(&self) {
        let mut g = self.inner.lock().unwrap();
        g.segs.clear();
        g.queued.clear();
        g.ended.clear();
        g.done.clear();
        g.total = 0;
    }

    /// Samples currently queued (16 kHz mono), used for metrics/pacing.
    pub fn depth_samples(&self) -> usize {
        self.inner.lock().unwrap().total
    }
}

// --- tests ----------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pull_is_fifo_across_utterances() {
        let ring = OutputRing::new();
        ring.begin(1);
        ring.push(1, &[1, 2, 3]);
        ring.begin(2);
        ring.push(2, &[4, 5]);
        let mut buf = [0i16; 8];
        let n = ring.pull(&mut buf);
        assert_eq!(n, 5);
        assert_eq!(&buf[..5], &[1, 2, 3, 4, 5]);
    }

    #[test]
    fn finished_only_after_last_sample_pulled_and_ended() {
        let ring = OutputRing::new();
        ring.begin(9);
        ring.push(9, &[1, 2, 3, 4]);
        let mut buf = [0i16; 2];
        ring.pull(&mut buf);
        assert!(ring.take_finished().is_empty(), "half-pulled: not finished");
        ring.finish(9);
        assert!(ring.take_finished().is_empty(), "ended but audio queued");
        ring.pull(&mut buf);
        assert_eq!(ring.take_finished(), vec![9]);
        assert!(ring.take_finished().is_empty(), "reported once only");
    }

    #[test]
    fn finish_after_everything_pulled_completes_immediately() {
        let ring = OutputRing::new();
        ring.begin(3);
        ring.push(3, &[7, 7]);
        let mut buf = [0i16; 4];
        assert_eq!(ring.pull(&mut buf), 2);
        ring.finish(3); // play_end arrives after audio already drained
        assert_eq!(ring.take_finished(), vec![3]);
    }

    #[test]
    fn zero_chunk_utterance_completes() {
        let ring = OutputRing::new();
        ring.begin(5);
        ring.finish(5);
        assert_eq!(ring.take_finished(), vec![5]);
    }

    #[test]
    fn flush_drops_audio_and_kills_pending_utterances() {
        let ring = OutputRing::new();
        ring.begin(1);
        ring.push(1, &[1; 100]);
        ring.finish(1); // fully ended, but audio still queued → still killable
        ring.begin(2);
        ring.push(2, &[2; 50]);
        ring.flush();
        assert_eq!(ring.depth_samples(), 0);
        let mut buf = [0i16; 16];
        assert_eq!(ring.pull(&mut buf), 0, "flushed ring plays nothing");
        assert!(ring.take_finished().is_empty(), "killed → never played");
        // The ring keeps working after a flush: a fresh utterance (even one
        // reusing a killed id) plays and completes normally.
        ring.begin(1);
        ring.push(1, &[9; 10]);
        ring.finish(1);
        let mut rest = [0i16; 10];
        assert_eq!(ring.pull(&mut rest), 10);
        assert_eq!(ring.take_finished(), vec![1]);
    }

    /// A push racing a flush (decoder already held the chunk) must be
    /// dropped — otherwise stale audio survives barge-in. This is the
    /// race `decode_pcm` can hit between receiving a chunk and pushing it.
    #[test]
    fn push_after_flush_without_begin_is_dropped() {
        let ring = OutputRing::new();
        ring.begin(4);
        ring.push(4, &[1; 32]);
        ring.flush();
        ring.push(4, &[2; 32]); // late chunk from a flushed utterance
        assert_eq!(ring.depth_samples(), 0, "flushed id cannot resurrect");
        ring.finish(4);
        assert!(ring.take_finished().is_empty());
        // Never-begun ids are dropped too.
        ring.push(99, &[3; 8]);
        assert_eq!(ring.depth_samples(), 0);
    }

    #[test]
    fn depth_tracks_push_and_pull() {
        let ring = OutputRing::new();
        ring.begin(1);
        ring.push(1, &[0; 320]);
        assert_eq!(ring.depth_samples(), 320);
        let mut buf = [0i16; 100];
        ring.pull(&mut buf);
        assert_eq!(ring.depth_samples(), 220);
    }
}
