//! Flush ordering between the real output pump and a fake speaker callback.
//! The fake callback is `honor_flush` driven by the test thread, exactly the
//! logic the cpal and loopback callbacks run.

use crate::duplex::{flush_output, flush_output_with, honor_flush};
use crate::output_stream_tests::{drain, start, start_with, wait_cycles};
use crate::protocol::{ControlOut, PlayIdentity, MSG_CONTROL, SAMPLE_RATE};
use crate::resample::{i16_to_f32, StreamResampler};
use std::sync::atomic::Ordering;
use std::time::{Duration, Instant};

fn play(id: u32) -> PlayIdentity {
    PlayIdentity { id, generation: 1 }
}

/// 25 ms of tone: fits the 50 ms device ring, so the whole play is pushed and finished.
fn short_tone() -> Vec<i16> {
    (0..400)
        .map(|i| ((i as f32 * 0.09).sin() * 8_000.0) as i16)
        .collect()
}

fn played_ids(rx: &std::sync::mpsc::Receiver<Vec<u8>>) -> Vec<PlayIdentity> {
    rx.try_iter()
        .filter(|m| m[4] == MSG_CONTROL)
        .filter_map(|m| match serde_json::from_slice(&m[5..]) {
            Ok(ControlOut::Played { play }) => Some(play),
            _ => None,
        })
        .collect()
}

/// A finished old play sits unheard in the device ring when a flush clears it. The cleared
/// samples count as gone, but the flushed play is never reported `played`, and the next
/// finite play still receives its receipt.
#[test]
fn flush_discards_are_accounted_and_never_report_the_flushed_play_but_the_next_one_finishes() {
    let (pump, ring, mut dev_cons) = start();
    let counters = pump.counters.clone();
    let (old, next) = (play(1), play(2));
    ring.begin(old);
    ring.push(old, &short_tone());
    ring.finish(old);
    wait_cycles(&counters, 4, Duration::from_secs(2));

    flush_output_with(&counters, &ring, || {
        honor_flush(&counters, &mut dev_cons);
    });
    assert!(counters.samples_discarded.load(Ordering::Relaxed) > 0);
    let mut heard = Vec::new();
    drain(&mut dev_cons, &counters, &mut heard);
    assert!(heard.is_empty(), "flushed audio leaked: {}", heard.len());
    assert!(
        played_ids(&pump.terminal).is_empty(),
        "flushed play reported played"
    );

    ring.begin(next);
    ring.push(next, &short_tone());
    ring.finish(next);
    let until = Instant::now() + Duration::from_secs(2);
    let mut played = Vec::new();
    while played.is_empty() && Instant::now() < until {
        drain(&mut dev_cons, &counters, &mut heard);
        played = played_ids(&pump.terminal);
    }
    assert_eq!(
        played,
        vec![next],
        "the next finite play must receive its receipt"
    );
}

/// The callback first observes the flush after the pump already has the next stream. The
/// pump holds that audio back until the clear is acknowledged, so the new prefix survives.
#[test]
fn a_late_callback_clear_cannot_swallow_the_start_of_the_next_stream() {
    let (pump, ring, mut dev_cons) = start();
    let counters = pump.counters.clone();
    // The pump must be running (and have read its epoch) before the flush happens.
    wait_cycles(&counters, 2, Duration::from_secs(2));
    flush_output(&counters, &ring);
    let next = play(2);
    ring.begin(next);
    let chunk = short_tone();
    ring.push(next, &chunk);
    // Several pump cycles pass before the callback runs at all.
    wait_cycles(&counters, 4, Duration::from_millis(500));
    honor_flush(&counters, &mut dev_cons);
    let mut actual = Vec::new();
    drain(&mut dev_cons, &counters, &mut actual);
    drop(pump);

    let mut input = Vec::new();
    i16_to_f32(&chunk, &mut input);
    let mut expected = Vec::new();
    StreamResampler::new(SAMPLE_RATE, 48_000).process(&input, &mut expected);
    let expected: Vec<f32> = expected.into_iter().flat_map(|s| [s, s]).collect();
    assert_eq!(
        actual.len(),
        expected.len(),
        "start of the new stream was cleared"
    );
    let error = actual
        .iter()
        .zip(&expected)
        .map(|(a, b)| (a - b).abs())
        .fold(0.0_f32, f32::max);
    assert!(error < 0.000_01, "new stream corrupted: {error}");
}

fn assert_new_stream_intact(actual: &[f32], chunk: &[i16]) {
    let mut input = Vec::new();
    i16_to_f32(chunk, &mut input);
    let mut expected = Vec::new();
    StreamResampler::new(SAMPLE_RATE, 48_000).process(&input, &mut expected);
    let expected: Vec<f32> = expected.into_iter().flat_map(|s| [s, s]).collect();
    assert_eq!(
        actual.len(),
        expected.len(),
        "start of the new stream was cleared"
    );
    let error = actual
        .iter()
        .zip(&expected)
        .map(|(a, b)| (a - b).abs())
        .fold(0.0_f32, f32::max);
    assert!(error < 0.000_01, "new stream corrupted: {error}");
}

/// Ready is emitted before the pump thread runs, so a flush can already be pending (and its
/// speaker clear unacknowledged) when the pump starts. It must still hold the next stream
/// back until the clear is acknowledged.
#[test]
fn a_flush_requested_before_the_pump_starts_still_waits_for_the_speaker_clear() {
    let chunk = short_tone();
    let next = play(2);
    let (pump, _ring, mut dev_cons) = start_with(|counters, ring| {
        flush_output(counters, ring);
        ring.begin(next);
        ring.push(next, &short_tone());
    });
    let counters = pump.counters.clone();
    wait_cycles(&counters, 4, Duration::from_millis(500));
    // The speaker callback finally runs, as a fresh thread would: with no history.
    honor_flush(&counters, &mut dev_cons);
    let mut actual = Vec::new();
    drain(&mut dev_cons, &counters, &mut actual);
    drop(pump);
    assert_new_stream_intact(&actual, &chunk);
}

/// The production loopback callback thread reads its epoch inside the new thread, so a flush
/// requested before it runs must still be cleared and acknowledged.
#[test]
fn the_loopback_callback_acknowledges_a_flush_requested_before_it_started() {
    let spec = crate::replay::loopback_spec();
    let ((in_prod, _in_cons), (_dev_prod, dev_cons), _far) =
        crate::duplex::make_rings(&spec, &spec);
    let counters = std::sync::Arc::new(crate::duplex::Counters::new());
    let ring = crate::ring::OutputRing::new();
    flush_output(&counters, &ring);
    let thread = crate::replay::spawn_loopback(counters.clone(), dev_cons, in_prod);
    let until = Instant::now() + Duration::from_secs(2);
    while counters.cleared_epoch.load(Ordering::Acquire) < 1 && Instant::now() < until {
        std::thread::sleep(Duration::from_millis(5));
    }
    let acknowledged = counters.cleared_epoch.load(Ordering::Acquire);
    counters.run.store(false, Ordering::Relaxed);
    thread.join().unwrap();
    assert_eq!(acknowledged, 1, "a pre-start flush was never acknowledged");
}
