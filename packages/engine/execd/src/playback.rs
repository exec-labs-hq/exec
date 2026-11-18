//! Playback admission boundary for decoder jobs.

use crate::decode::PlayJob;
use crate::protocol::{ControlOut, PlayFormat, PlayIdentity};
use crate::ring::OutputRing;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::sync::Arc;

/// Why a new playback utterance was not admitted.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum AdmissionError {
    Duplicate,
    Busy,
}

/// Every accepted play retains one bounded lifecycle slot through terminal
/// delivery. This bounds chunk pipes plus ring `done` and pump deadlines.
pub(crate) const MAX_ACTIVE_PLAYS: usize = 16;

/// Per-utterance data pipe. The cancellation flag distinguishes a normal
/// `play_end` sender drop from a drop caused by input saturation.
struct ActivePlay {
    sender: Option<mpsc::SyncSender<Vec<u8>>>,
    pub(crate) cancelled: Arc<AtomicBool>,
}

/// Control-loop-owned admission state. Entries remain after `play_end` until
/// the output pump has handed a terminal result to the terminal output lane.
pub(crate) struct ActivePlays {
    plays: HashMap<PlayIdentity, ActivePlay>,
}

impl ActivePlays {
    pub(crate) fn new() -> Self {
        Self {
            plays: HashMap::new(),
        }
    }

    pub(crate) fn clear(&mut self) {
        self.plays.clear();
    }

    pub(crate) fn is_empty(&self) -> bool {
        self.plays.is_empty()
    }

    pub(crate) fn complete(&mut self, play: PlayIdentity) {
        self.plays.remove(&play);
    }
}

/// Allocate one chunk pipe and queue its decoder job.
pub(crate) fn admit(
    play: PlayIdentity,
    format: PlayFormat,
    flush_generation: u64,
    ring: &OutputRing,
    active: &mut ActivePlays,
    job_tx: &mpsc::SyncSender<PlayJob>,
) -> Result<(), AdmissionError> {
    if active.plays.contains_key(&play) {
        return Err(AdmissionError::Duplicate);
    }
    if active.plays.len() >= MAX_ACTIVE_PLAYS {
        return Err(AdmissionError::Busy);
    }
    let (tx, rx) = mpsc::sync_channel::<Vec<u8>>(32);
    let cancelled = Arc::new(AtomicBool::new(false));
    let job = PlayJob {
        play,
        format,
        chunks: rx,
        flush_generation,
        cancelled: Arc::clone(&cancelled),
    };
    if job_tx.try_send(job).is_err() {
        return Err(AdmissionError::Busy);
    }
    ring.begin(play);
    active.plays.insert(
        play,
        ActivePlay {
            sender: Some(tx),
            cancelled,
        },
    );
    Ok(())
}

/// Queue one encoded chunk. A full or disconnected pipe means a decoder
/// cannot receive the complete utterance, so abort its ring state and make
/// the job distinguish the sender drop from a normal `play_end`.
pub(crate) fn queue_chunk(
    play: PlayIdentity,
    audio: Vec<u8>,
    ring: &OutputRing,
    active: &mut ActivePlays,
) -> Option<ControlOut> {
    let saturated = match active.plays.get_mut(&play) {
        // A decoder failure already owns the terminal. Late chunks may race
        // the pump returning its lifecycle slot to this control loop.
        Some(active) if active.cancelled.load(Ordering::Acquire) => {
            active.sender = None;
            false
        }
        Some(active) => match active.sender.as_ref().map(|sender| sender.try_send(audio)) {
            Some(Ok(())) => false,
            // Claim the terminal atomically: the decoder may have failed
            // between the cancellation check and this send attempt.
            Some(Err(_)) => !active.cancelled.swap(true, Ordering::AcqRel),
            None => false,
        },
        None => false,
    };
    if saturated {
        if let Some(active) = active.plays.get_mut(&play) {
            active.sender = None;
        }
        ring.abort(play);
        return Some(ControlOut::Error {
            message: format!("utterance {} input pipe saturated", play.id),
            play: Some(play),
        });
    }
    None
}

/// Mark that no more chunks may arrive while retaining the lifecycle slot.
pub(crate) fn end(play: PlayIdentity, active: &mut ActivePlays) {
    if let Some(active) = active.plays.get_mut(&play) {
        active.sender = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejected_decoder_admission_leaves_no_ring_metadata() {
        let ring = OutputRing::new();
        let (job_tx, _job_rx) = mpsc::sync_channel(0);
        let mut active = ActivePlays::new();

        for id in 1..=128 {
            assert_eq!(
                admit(
                    PlayIdentity {
                        id,
                        generation: id as u64
                    },
                    PlayFormat::Pcm16k,
                    0,
                    &ring,
                    &mut active,
                    &job_tx,
                ),
                Err(AdmissionError::Busy)
            );
        }

        assert!(active.plays.is_empty());
        assert_eq!(
            ring.tracked_utterance_count(),
            0,
            "rejected play_begin values must not accumulate ring state"
        );
    }

    #[test]
    fn active_play_cap_bounds_zero_audio_ring_metadata() {
        let ring = OutputRing::new();
        let (job_tx, _job_rx) = mpsc::sync_channel(MAX_ACTIVE_PLAYS);
        let mut active = ActivePlays::new();

        for generation in 1..=MAX_ACTIVE_PLAYS as u64 {
            admit(
                PlayIdentity { id: 7, generation },
                PlayFormat::Pcm16k,
                0,
                &ring,
                &mut active,
                &job_tx,
            )
            .unwrap();
        }

        assert_eq!(active.plays.len(), MAX_ACTIVE_PLAYS);
        assert_eq!(ring.tracked_utterance_count(), MAX_ACTIVE_PLAYS);
        assert_eq!(
            admit(
                PlayIdentity {
                    id: 7,
                    generation: MAX_ACTIVE_PLAYS as u64 + 1,
                },
                PlayFormat::Pcm16k,
                0,
                &ring,
                &mut active,
                &job_tx,
            ),
            Err(AdmissionError::Busy)
        );
        assert_eq!(active.plays.len(), MAX_ACTIVE_PLAYS);
        assert_eq!(ring.tracked_utterance_count(), MAX_ACTIVE_PLAYS);
    }

    #[test]
    fn saturated_chunk_pipe_aborts_its_utterance_without_played_state() {
        let ring = OutputRing::new();
        let (job_tx, _job_rx) = mpsc::sync_channel(1);
        let mut active = ActivePlays::new();
        let id = 19;
        let play = PlayIdentity { id, generation: 1 };
        admit(play, PlayFormat::Pcm16k, 0, &ring, &mut active, &job_tx).unwrap();

        for _ in 0..32 {
            assert!(queue_chunk(play, vec![0; 2], &ring, &mut active).is_none());
        }
        assert_eq!(
            queue_chunk(play, vec![0; 2], &ring, &mut active),
            Some(ControlOut::Error {
                message: "utterance 19 input pipe saturated".into(),
                play: Some(play),
            })
        );

        assert!(active
            .plays
            .get(&play)
            .is_some_and(|active| active.sender.is_none()));
        assert_eq!(ring.tracked_utterance_count(), 0);
        assert!(ring.take_finished().is_empty());
    }

    #[test]
    fn late_chunk_after_decoder_failure_cannot_emit_second_terminal() {
        let ring = OutputRing::new();
        let (job_tx, job_rx) = mpsc::sync_channel(1);
        let mut active = ActivePlays::new();
        let play = PlayIdentity {
            id: 29,
            generation: 1,
        };
        admit(play, PlayFormat::Pcm16k, 0, &ring, &mut active, &job_tx).unwrap();
        let job = job_rx.recv().unwrap();
        // The decoder has emitted its terminal but control has not retired it yet.
        job.cancelled.store(true, Ordering::Release);
        ring.abort(play);
        drop(job);
        assert!(queue_chunk(play, vec![0; 2], &ring, &mut active).is_none());
        assert_eq!(ring.tracked_utterance_count(), 0);
    }
}
