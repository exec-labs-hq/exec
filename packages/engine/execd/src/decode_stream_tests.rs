use super::*;
use std::sync::mpsc;
use std::time::Instant;

const CAPACITY: usize = crate::protocol::SAMPLE_RATE as usize * 2;

struct Worker {
    ring: Arc<OutputRing>,
    counters: Arc<Counters>,
    chunks: mpsc::Sender<Vec<u8>>,
    cancelled: Arc<AtomicBool>,
    terminal: mpsc::Receiver<Vec<u8>>,
    jobs: mpsc::Sender<PlayJob>,
    handle: std::thread::JoinHandle<()>,
}

fn worker(format: PlayFormat) -> Worker {
    let ring = Arc::new(OutputRing::new());
    let counters = Arc::new(Counters::new());
    let cancelled = Arc::new(AtomicBool::new(false));
    let (out, terminal, _control, _realtime) = crate::output::Outbox::test(counters.clone());
    let (jobs, job_rx) = mpsc::channel();
    let (chunks, chunk_rx) = mpsc::channel();
    ring.begin(17);
    jobs.send(PlayJob {
        play: 17.into(),
        format,
        chunks: chunk_rx,
        flush_generation: 0,
        cancelled: cancelled.clone(),
    })
    .unwrap();
    let (r, c) = (ring.clone(), counters.clone());
    let handle = std::thread::spawn(move || run_decoder(job_rx, r, c, out));
    Worker {
        ring,
        counters,
        chunks,
        cancelled,
        terminal,
        jobs,
        handle,
    }
}

fn pcm(samples: &[i16]) -> Vec<u8> {
    samples.iter().flat_map(|s| s.to_le_bytes()).collect()
}

fn await_full(ring: &OutputRing) {
    let deadline = Instant::now() + Duration::from_secs(1);
    while ring.depth_samples() < CAPACITY && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(1));
    }
    assert_eq!(ring.depth_samples(), CAPACITY);
}

fn transient_pressure_preserves_stream(format: PlayFormat, samples: Vec<i16>, expected: Vec<i16>) {
    let w = worker(format);
    w.chunks.send(pcm(&samples)).unwrap();
    await_full(&w.ring);
    // Keep the continuous source open while its decoded block exceeds the ring.
    std::thread::sleep(Duration::from_millis(50));
    let mut heard = Vec::new();
    let deadline = Instant::now() + Duration::from_millis(500);
    let mut buf = [0; 640];
    while heard.len() < expected.len() && Instant::now() < deadline {
        let n = w.ring.pull(&mut buf);
        heard.extend_from_slice(&buf[..n]);
        std::thread::sleep(Duration::from_millis(1));
    }
    drop(w.chunks);
    drop(w.jobs);
    w.handle.join().unwrap();
    loop {
        let n = w.ring.pull(&mut buf);
        heard.extend_from_slice(&buf[..n]);
        if n == 0 {
            break;
        }
    }
    assert_eq!(
        heard.len(),
        expected.len(),
        "temporary pressure lost samples"
    );
    assert_eq!(heard, expected);
    assert_eq!(w.ring.dropped_samples(), 0);
    assert_eq!(w.ring.take_finished(), vec![17]);
    assert!(w.terminal.try_recv().is_err());
}

#[test]
fn pcm16k_recovers_losslessly_from_transient_ring_pressure() {
    let samples: Vec<i16> = (0..CAPACITY + 3200).map(|n| (n % 10000) as i16).collect();
    transient_pressure_preserves_stream(PlayFormat::Pcm16k, samples.clone(), samples);
}

#[test]
fn pcm24k_recovers_losslessly_from_transient_ring_pressure() {
    let samples: Vec<i16> = (0..54_000).map(|n| (n % 10000) as i16).collect();
    let mut src = Vec::new();
    i16_to_f32(&samples, &mut src);
    let mut resampled = Vec::new();
    let mut resampler = StreamResampler::new(24_000, crate::protocol::SAMPLE_RATE);
    resampler.process(&src, &mut resampled);
    resampler.finish(&mut resampled);
    let mut expected = Vec::new();
    f32_to_i16(&resampled, &mut expected);
    transient_pressure_preserves_stream(PlayFormat::Pcm24k, samples, expected);
}

#[test]
fn stalled_continuous_stream_reports_error_before_source_eof() {
    let w = worker(PlayFormat::Pcm16k);
    w.chunks.send(pcm(&vec![123; CAPACITY + 320])).unwrap();
    await_full(&w.ring);
    // The source remains open throughout the terminal wait.
    let terminal = w.terminal.recv_timeout(Duration::from_secs(3));
    drop(w.chunks);
    drop(w.jobs);
    w.handle.join().unwrap();
    let bytes = terminal.expect("a stalled stream must fail without waiting for source EOF");
    let error: ControlOut = serde_json::from_slice(&bytes[5..]).unwrap();
    assert_eq!(
        error,
        ControlOut::Error {
            message: "utterance 17 exceeded the playback buffer".into(),
            play: Some(17.into()),
        }
    );
    assert!(w.ring.take_finished().is_empty());
    assert_eq!(w.ring.depth_samples(), 0);
    assert_eq!(w.ring.tracked_utterance_count(), 0);
    assert_eq!(w.ring.take_retired(), vec![17]);
}

#[test]
fn flush_interrupts_ring_pressure_without_error_or_played() {
    let w = worker(PlayFormat::Pcm16k);
    w.chunks.send(pcm(&vec![123; CAPACITY + 320])).unwrap();
    await_full(&w.ring);
    w.counters.flush_epoch.fetch_add(1, Ordering::Relaxed);
    w.ring.flush();
    drop(w.chunks);
    drop(w.jobs);
    w.handle.join().unwrap();
    assert_eq!(w.ring.depth_samples(), 0);
    assert!(w.ring.take_finished().is_empty());
    assert!(w.terminal.try_recv().is_err());
}

#[test]
fn cancellation_interrupts_ring_pressure_without_played() {
    let w = worker(PlayFormat::Pcm16k);
    w.chunks.send(pcm(&vec![123; CAPACITY + 320])).unwrap();
    await_full(&w.ring);
    w.cancelled.store(true, Ordering::Release);
    drop(w.chunks);
    drop(w.jobs);
    w.handle.join().unwrap();
    assert_eq!(w.ring.depth_samples(), 0);
    assert!(w.ring.take_finished().is_empty());
    assert!(w.terminal.try_recv().is_err());
}

#[test]
fn shutdown_interrupts_ring_pressure_before_stall_deadline() {
    let w = worker(PlayFormat::Pcm16k);
    w.chunks.send(pcm(&vec![123; CAPACITY + 320])).unwrap();
    await_full(&w.ring);
    w.counters.run.store(false, Ordering::Relaxed);
    let deadline = Instant::now() + Duration::from_millis(150);
    while w.ring.tracked_utterance_count() != 0 && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(1));
    }
    let promptly_aborted = w.ring.tracked_utterance_count() == 0;
    drop(w.chunks);
    drop(w.jobs);
    w.handle.join().unwrap();
    assert!(
        promptly_aborted,
        "shutdown must not wait for output progress"
    );
    assert!(w.ring.take_finished().is_empty());
    assert!(w.terminal.try_recv().is_err());
}
