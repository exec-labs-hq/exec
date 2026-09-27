use crate::protocol::{PlayIdentity, SAMPLE_RATE};
use crate::ring::OutputRing;

#[test]
fn output_ring_bounds_fast_decoder_and_drops_tail() {
    const MAX_OUTPUT_SAMPLES: usize = SAMPLE_RATE as usize * 2;

    let ring = OutputRing::new();
    let decoded: Vec<i16> = (0..MAX_OUTPUT_SAMPLES + 320)
        .map(|sample| (sample % i16::MAX as usize) as i16)
        .collect();
    ring.begin(1);
    ring.push(1, &decoded);

    assert_eq!(
        ring.depth_samples(),
        MAX_OUTPUT_SAMPLES,
        "a faster-than-realtime decoder must not grow the playback queue past its cap"
    );
    assert_eq!(ring.dropped_samples(), 320, "the overflow must be counted");

    let mut pulled = vec![0; decoded.len()];
    assert_eq!(ring.pull(&mut pulled), MAX_OUTPUT_SAMPLES);
    assert_eq!(
        &pulled[..MAX_OUTPUT_SAMPLES],
        &decoded[..MAX_OUTPUT_SAMPLES]
    );
}

#[test]
fn truncated_utterance_never_becomes_played() {
    const MAX_OUTPUT_SAMPLES: usize = SAMPLE_RATE as usize * 2;

    let ring = OutputRing::new();
    ring.begin(17);
    ring.push(17, &vec![1; MAX_OUTPUT_SAMPLES + 1]);
    ring.finish(17);

    let mut pulled = vec![0; MAX_OUTPUT_SAMPLES];
    assert_eq!(ring.pull(&mut pulled), MAX_OUTPUT_SAMPLES);
    assert!(
        ring.take_finished().is_empty(),
        "a tail-truncated utterance must never reach the Played path"
    );
    assert_eq!(ring.tracked_utterance_count(), 0);
}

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
fn stale_generation_cancellation_cannot_abort_reused_numeric_id() {
    let ring = OutputRing::new();
    let old = PlayIdentity {
        id: 41,
        generation: 1,
    };
    let current = PlayIdentity {
        id: 41,
        generation: 2,
    };

    ring.begin(old);
    ring.push(old, &[1, 2]);
    ring.begin(current);
    ring.push(current, &[3, 4]);

    // A delayed cancellation for the first use of id 41 must leave the
    // second use intact.
    ring.abort(old);
    ring.finish(current);
    let mut pulled = [0_i16; 4];
    assert_eq!(ring.pull(&mut pulled), 2);
    assert_eq!(&pulled[..2], &[3, 4]);
    assert_eq!(ring.take_finished(), vec![current]);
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

/// A push racing a flush (decoder already held the chunk) must be dropped —
/// otherwise stale audio survives barge-in. This is the race `decode_pcm` can
/// hit between receiving a chunk and pushing it.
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
