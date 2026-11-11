//! Flushable output ring — the queue of decoded speech waiting to play.
//!
//! What: holds 16 kHz mono PCM per utterance, in play order, between the
//! decoder and the output pump. Tracks exactly when each utterance's final
//! sample has been handed onward, and forgets everything instantly on flush.
//! Why: barge-in. When the user talks over Exec, `flush` must kill all queued
//! speech *now*; the buffers closer to the device stay small (≤ ~50 ms device
//! ring, dropped by the speaker callback on flush, + ~15 ms OS buffer — see
//! `duplex.rs`), so silence is near-immediate.
//! Only pump/decoder/control threads lock this queue, never audio callbacks.
//! The decoder adds labelled sound; the playback pump takes it from the front.
//! A completed identity reaches "finished" after its last sample is pulled.
//! Flush clears queued audio without reporting it finished.

use crate::protocol::{PlayIdentity, SAMPLE_RATE};
use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::Mutex;

/// Maximum decoded PCM retained for playback: two seconds of 16 kHz mono
/// audio (64 KiB). Keeping the cap here makes memory and added playback
/// latency independent of decoder speed.
const MAX_OUTPUT_SAMPLES: usize = SAMPLE_RATE as usize * 2;

/// Result of attempting to append one decoded PCM chunk.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PushOutcome {
    Queued,
    Truncated,
    Ignored,
}

/// One contiguous run of PCM belonging to a single utterance.
struct Segment {
    play: PlayIdentity,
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
    queued: HashMap<PlayIdentity, usize>,
    /// Utterance ids whose `finish` (play_end) has been seen.
    ended: HashMap<PlayIdentity, ()>,
    /// Ids fully pulled AND ended — awaiting `take_finished`.
    done: Vec<PlayIdentity>,
    /// Terminal failures whose PCM metadata is fully retired. The output pump
    /// releases their active-play slot after observing this queue.
    retired: Vec<PlayIdentity>,
    /// Utterances whose tail was discarded after the ring reached capacity.
    /// They can play their retained prefix, but never become `done`.
    truncated: HashSet<PlayIdentity>,
    /// Total samples queued (fast depth for metrics / pacing).
    total: usize,
    /// Samples discarded because the playback queue was already full.
    dropped: u64,
    last_source: Option<PlayIdentity>,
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
                retired: Vec::new(),
                truncated: HashSet::new(),
                total: 0,
                dropped: 0,
                last_source: None,
            }),
        }
    }

    /// Register an utterance (on `play_begin`). Makes a zero-chunk utterance
    /// still complete correctly: begin + finish with no audio → `played`.
    pub fn begin(&self, play: impl Into<PlayIdentity>) {
        let play = play.into();
        let mut g = self.inner.lock().unwrap();
        g.queued.entry(play).or_insert(0);
    }

    /// Append decoded PCM for `id`. Order of calls is play order. Only ids
    /// currently registered (via `begin`, not yet completed or flushed) may
    /// queue audio. On overflow, retain accepted audio and drop the new tail.
    /// This primitive never waits; the decoder paces its pushes separately.
    pub fn push(&self, play: impl Into<PlayIdentity>, pcm: &[i16]) -> PushOutcome {
        let play = play.into();
        if pcm.is_empty() {
            return PushOutcome::Queued;
        }
        let mut g = self.inner.lock().unwrap();
        // Audio after play_end is a protocol violation — drop it rather than
        // let it corrupt the finished bookkeeping.
        if g.ended.contains_key(&play) {
            return PushOutcome::Ignored;
        }
        // Unregistered id = the utterance was flushed (or never begun): a
        // decoder that already had this chunk in hand when the flush landed
        // must not resurrect it, or 20 ms of stale speech would survive
        // barge-in. Dropping here is what makes `flush` race-free.
        if !g.queued.contains_key(&play) {
            return PushOutcome::Ignored;
        }
        if g.truncated.contains(&play) {
            g.dropped = g.dropped.saturating_add(pcm.len() as u64);
            return PushOutcome::Truncated;
        }
        let accepted = pcm.len().min(MAX_OUTPUT_SAMPLES.saturating_sub(g.total));
        let dropped = pcm.len() - accepted;
        g.dropped = g.dropped.saturating_add(dropped as u64);
        if dropped > 0 {
            g.truncated.insert(play);
        }
        if accepted > 0 {
            let Some(queued) = g.queued.get_mut(&play) else {
                return PushOutcome::Ignored;
            };
            *queued += accepted;
            g.total += accepted;
            g.segs.push_back(Segment {
                play,
                data: pcm[..accepted].to_vec(),
                pos: 0,
            });
        }
        if dropped > 0 {
            PushOutcome::Truncated
        } else {
            PushOutcome::Queued
        }
    }

    /// Mark that no more PCM will arrive for `id` (decoder saw play_end).
    /// A fully retained utterance completes once its queued PCM drains; a
    /// truncated utterance only cleans up its retained state.
    pub fn finish(&self, play: impl Into<PlayIdentity>) {
        let play = play.into();
        let mut g = self.inner.lock().unwrap();
        match g.queued.get(&play).copied() {
            // Unknown id: flushed already — never report it finished.
            None => {}
            Some(0) if g.truncated.remove(&play) => {
                g.queued.remove(&play);
                g.ended.remove(&play);
                g.retired.push(play);
            }
            Some(0) => {
                g.queued.remove(&play);
                g.done.push(play);
            }
            Some(_) => {
                g.ended.insert(play, ());
            }
        }
    }

    /// Abandon one utterance whose source became incomplete. Any prefix still
    /// queued is dropped and the id can never become `played`.
    pub fn abort(&self, play: impl Into<PlayIdentity>) {
        let play = play.into();
        let mut g = self.inner.lock().unwrap();
        let known = g.queued.contains_key(&play)
            || g.ended.contains_key(&play)
            || g.truncated.contains(&play)
            || g.done.contains(&play);
        let mut removed = 0;
        g.segs.retain(|segment| {
            if segment.play != play {
                return true;
            }
            removed += segment.data.len() - segment.pos;
            false
        });
        g.total = g.total.saturating_sub(removed);
        g.queued.remove(&play);
        g.ended.remove(&play);
        g.truncated.remove(&play);
        g.done.retain(|done| *done != play);
        if known {
            g.retired.push(play);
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
            let play = seg.play;
            let seg_empty = seg.pos == seg.data.len();
            g.last_source = Some(play);
            if seg_empty {
                g.segs.pop_front();
            }
            g.total -= take;
            if let Some(remaining) = g.queued.get_mut(&play) {
                *remaining -= take;
                if *remaining == 0 && g.ended.contains_key(&play) {
                    g.queued.remove(&play);
                    g.ended.remove(&play);
                    if !g.truncated.remove(&play) {
                        g.done.push(play);
                    } else {
                        g.retired.push(play);
                    }
                }
            }
        }
        written
    }

    /// Collect ids whose final sample has been pulled since the last call.
    /// The output pump turns these into `played` messages once the samples
    /// have actually left to the device (see duplex.rs deadline logic).
    pub fn take_finished(&self) -> Vec<PlayIdentity> {
        let mut g = self.inner.lock().unwrap();
        std::mem::take(&mut g.done)
    }

    /// Collect identities whose terminal failure was emitted and whose output
    /// ring metadata is now gone.
    pub fn take_retired(&self) -> Vec<PlayIdentity> {
        let mut g = self.inner.lock().unwrap();
        std::mem::take(&mut g.retired)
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
        g.retired.clear();
        g.truncated.clear();
        g.total = 0;
        g.last_source = None;
    }

    /// Samples currently queued (16 kHz mono), used for metrics/pacing.
    pub fn depth_samples(&self) -> usize {
        self.inner.lock().unwrap().total
    }

    /// Free PCM capacity for the sole decoder producer's paced pushes.
    pub fn available_samples(&self) -> usize {
        MAX_OUTPUT_SAMPLES.saturating_sub(self.inner.lock().unwrap().total)
    }

    /// The source most recently pulled stays open across gaps, until its actual EOF.
    pub fn source_is_open(&self) -> bool {
        let g = self.inner.lock().unwrap();
        g.last_source
            .is_some_and(|play| g.queued.contains_key(&play))
    }

    /// Total decoded samples dropped at the bounded playback queue since the
    /// ring was created. This survives `flush` for regression coverage.
    #[cfg(test)]
    pub fn dropped_samples(&self) -> u64 {
        self.inner.lock().unwrap().dropped
    }

    /// Number of utterances with state retained by the ring. Test-only so
    /// admission regressions can prove rejected work leaves no metadata.
    #[cfg(test)]
    pub fn tracked_utterance_count(&self) -> usize {
        self.inner.lock().unwrap().queued.len()
    }
}
