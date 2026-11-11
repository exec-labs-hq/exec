//! Exercise the real output pump with an open streaming utterance and burst delivery.

use crate::duplex::{make_rings, run_output_pump, Counters, SideSpec};
use crate::output::Outbox;
use crate::protocol::{PlayIdentity, SAMPLE_RATE};
use crate::resample::{i16_to_f32, StreamResampler};
use crate::ring::OutputRing;
use ringbuf::traits::Consumer;
use ringbuf::HeapCons;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

pub(crate) struct Pump {
    pub(crate) counters: Arc<Counters>,
    thread: Option<JoinHandle<()>>,
    pub(crate) terminal: std::sync::mpsc::Receiver<Vec<u8>>,
    _finished: std::sync::mpsc::Receiver<PlayIdentity>,
}

impl Drop for Pump {
    fn drop(&mut self) {
        self.counters.run.store(false, Ordering::Relaxed);
        if let Some(thread) = self.thread.take() {
            thread.join().unwrap();
        }
    }
}

pub(crate) fn drain(consumer: &mut HeapCons<f32>, counters: &Counters, output: &mut Vec<f32>) {
    let target = counters.output_cycles.load(Ordering::Acquire) + 6;
    let until = Instant::now() + Duration::from_secs(2);
    let mut buffer = [0.0; 2048];
    loop {
        crate::duplex::honor_flush(counters, consumer);
        let count = consumer.pop_slice(&mut buffer);
        output.extend_from_slice(&buffer[..count]);
        counters
            .samples_played
            .fetch_add(count as u64, Ordering::Relaxed);
        if counters.output_cycles.load(Ordering::Acquire) >= target && count == 0 {
            break;
        }
        assert!(
            Instant::now() < until,
            "Output pump did not complete its bounded test cycles."
        );
        std::thread::sleep(Duration::from_millis(1));
    }
}

pub(crate) fn start() -> (Pump, Arc<OutputRing>, HeapCons<f32>) {
    start_with(|_, _| {})
}

/// `before_pump` runs before the pump thread exists: a flush can arrive that early.
pub(crate) fn start_with(
    before_pump: impl FnOnce(&Counters, &OutputRing),
) -> (Pump, Arc<OutputRing>, HeapCons<f32>) {
    let input = SideSpec {
        name: "test-input".into(),
        rate: SAMPLE_RATE,
        channels: 1,
    };
    let output = SideSpec {
        name: "test-output".into(),
        rate: 48_000,
        channels: 2,
    };
    let ((_mic_prod, _mic_cons), (dev_prod, dev_cons), (far_prod, _far_cons)) =
        make_rings(&input, &output);
    let ring = Arc::new(OutputRing::new());
    let counters = Arc::new(Counters::new());
    let (outbox, terminal, _control, _realtime) = Outbox::test(counters.clone());
    let (finished, finished_rx) = std::sync::mpsc::sync_channel(16);
    before_pump(&counters, &ring);
    let thread = {
        let ring = ring.clone();
        let counters = counters.clone();
        std::thread::spawn(move || {
            run_output_pump(output, ring, counters, dev_prod, far_prod, outbox, finished)
        })
    };
    let pump = Pump {
        counters: counters.clone(),
        thread: Some(thread),
        terminal,
        _finished: finished_rx,
    };
    (pump, ring, dev_cons)
}

#[test]
fn an_open_voice_stream_never_injects_end_of_stream_padding_between_network_chunks() {
    let (pump, ring, mut dev_cons) = start();
    let counters = pump.counters.clone();
    let play = PlayIdentity {
        id: 1,
        generation: 1,
    };
    ring.begin(play);
    let chunk: Vec<i16> = (0..320)
        .map(|i| ((i as f32 * 0.09).sin() * 8_000.0) as i16)
        .collect();
    let mut actual = Vec::new();
    let mut expected = Vec::new();
    let mut samples = Vec::new();
    let mut reference = StreamResampler::new(SAMPLE_RATE, 48_000);
    for _ in 0..3 {
        assert_eq!(ring.push(play, &chunk), crate::ring::PushOutcome::Queued);
        samples.clear();
        i16_to_f32(&chunk, &mut samples);
        reference.process(&samples, &mut expected);
        drain(&mut dev_cons, &counters, &mut actual);
    }
    // The play is deliberately not finished: an empty ring here means a network gap,
    // not permission to call StreamResampler::finish and insert silence.
    drop(pump);
    let expected: Vec<f32> = expected
        .into_iter()
        .flat_map(|sample| [sample, sample])
        .collect();
    assert_eq!(
        actual.len(),
        expected.len(),
        "The output pump inserted audio that the open stream never supplied."
    );
    let maximum_error = actual
        .iter()
        .zip(&expected)
        .map(|(a, b)| (a - b).abs())
        .fold(0.0_f32, f32::max);
    assert!(
        maximum_error < 0.000_01,
        "Filter continuity changed across chunks: {maximum_error}"
    );
}

#[test]
fn a_real_eof_drains_the_filter_once_even_when_another_empty_play_is_registered() {
    for finish_before_drain in [true, false] {
        for next_registered in [true, false] {
            let (pump, ring, mut dev_cons) = start();
            let counters = pump.counters.clone();
            let play = PlayIdentity {
                id: 1,
                generation: 1,
            };
            ring.begin(play);
            // A partial 10 ms input chunk exercises the resampler's held tail.
            let chunk: Vec<i16> = (0..375)
                .map(|i| ((i as f32 * 0.09).sin() * 8_000.0) as i16)
                .collect();
            assert_eq!(ring.push(play, &chunk), crate::ring::PushOutcome::Queued);
            if next_registered {
                ring.begin(PlayIdentity {
                    id: 2,
                    generation: 1,
                });
            }
            if finish_before_drain {
                ring.finish(play);
            }
            let mut actual = Vec::new();
            drain(&mut dev_cons, &counters, &mut actual);
            if !finish_before_drain {
                ring.finish(play);
            }
            drain(&mut dev_cons, &counters, &mut actual);
            // Keep pumping after EOF to catch repeated tail padding.
            drain(&mut dev_cons, &counters, &mut actual);
            drop(pump);
            let mut reference = StreamResampler::new(SAMPLE_RATE, 48_000);
            let mut input = Vec::new();
            i16_to_f32(&chunk, &mut input);
            let mut expected = Vec::new();
            reference.process(&input, &mut expected);
            reference.finish(&mut expected);
            let expected: Vec<f32> = expected.into_iter().flat_map(|s| [s, s]).collect();
            assert_eq!(
                actual, expected,
                "EOF tail mismatch: early={finish_before_drain}, next={next_registered}"
            );
        }
    }
}

pub(crate) fn wait_cycles(counters: &Counters, cycles: u64, limit: Duration) {
    let target = counters.output_cycles.load(Ordering::Acquire) + cycles;
    let until = Instant::now() + limit;
    while counters.output_cycles.load(Ordering::Acquire) < target && Instant::now() < until {
        std::thread::sleep(Duration::from_millis(1));
    }
}

/// The speaker callback clears the device ring once it sees the new epoch. A pump pass that
/// began before the flush must not write old audio after that clear, and the next stream must
/// start from a clean filter.
#[test]
fn flush_never_lets_an_in_flight_pump_pass_write_old_audio_after_the_device_clear() {
    let (pump, ring, mut dev_cons) = start();
    let counters = pump.counters.clone();
    let old = PlayIdentity {
        id: 1,
        generation: 1,
    };
    ring.begin(old);
    let stale: Vec<i16> = vec![12_000; SAMPLE_RATE as usize];
    ring.push(old, &stale);
    // Let the pump fill the device ring completely; nothing is consumed.
    wait_cycles(&counters, 4, Duration::from_secs(2));

    crate::duplex::flush_output_with(&counters, &ring, || {
        // The callback observed the epoch and cleared. The pump may still be mid-pass here.
        crate::duplex::honor_flush(&counters, &mut dev_cons);
        wait_cycles(&counters, 3, Duration::from_millis(150));
    });
    let mut after_flush = Vec::new();
    drain(&mut dev_cons, &counters, &mut after_flush);
    assert!(
        after_flush.is_empty(),
        "{} stale samples reached the device after the flush cleared it",
        after_flush.len()
    );

    let next = PlayIdentity {
        id: 2,
        generation: 1,
    };
    ring.begin(next);
    let chunk: Vec<i16> = (0..320)
        .map(|i| ((i as f32 * 0.09).sin() * 8_000.0) as i16)
        .collect();
    ring.push(next, &chunk);
    let mut actual = Vec::new();
    drain(&mut dev_cons, &counters, &mut actual);
    drop(pump);
    let mut input = Vec::new();
    i16_to_f32(&chunk, &mut input);
    let mut expected = Vec::new();
    StreamResampler::new(SAMPLE_RATE, 48_000).process(&input, &mut expected);
    let expected: Vec<f32> = expected.into_iter().flat_map(|s| [s, s]).collect();
    assert_eq!(actual.len(), expected.len());
    let error = actual
        .iter()
        .zip(&expected)
        .map(|(a, b)| (a - b).abs())
        .fold(0.0_f32, f32::max);
    assert!(
        error < 0.000_01,
        "new stream was contaminated by the old one: {error}"
    );
}
