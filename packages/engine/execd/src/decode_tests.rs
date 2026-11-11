use super::*;
use std::sync::mpsc;

fn play(id: u32) -> PlayIdentity {
    PlayIdentity { id, generation: 1 }
}

fn spawn_worker(
    ring: &Arc<OutputRing>,
    counters: &Arc<Counters>,
) -> (
    mpsc::SyncSender<PlayJob>,
    std::thread::JoinHandle<()>,
    mpsc::Receiver<Vec<u8>>,
) {
    let (job_tx, job_rx) = mpsc::sync_channel(16);
    let (out_tx, terminal_rx, _control_rx, _realtime_rx) =
        crate::output::Outbox::test(Arc::clone(counters));
    let ring2 = Arc::clone(ring);
    let counters2 = Arc::clone(counters);
    let handle = std::thread::spawn(move || run_decoder(job_rx, ring2, counters2, out_tx));
    (job_tx, handle, terminal_rx)
}

#[test]
fn pcm_passthrough_handles_split_samples_and_finishes() {
    let ring = Arc::new(OutputRing::new());
    let counters = Arc::new(Counters::new());
    let (jobs, worker, _control_rx) = spawn_worker(&ring, &counters);

    let (chunk_tx, chunk_rx) = mpsc::channel();
    ring.begin(1);
    jobs.send(PlayJob {
        play: play(1),
        format: PlayFormat::Pcm16k,
        chunks: chunk_rx,
        flush_generation: 0,
        cancelled: Arc::new(AtomicBool::new(false)),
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
    let (jobs, worker, _control_rx) = spawn_worker(&ring, &counters);

    let (chunk_tx, chunk_rx) = mpsc::channel();
    ring.begin(7);
    jobs.send(PlayJob {
        play: play(7),
        format: PlayFormat::Pcm24k,
        chunks: chunk_rx,
        flush_generation: 0,
        cancelled: Arc::new(AtomicBool::new(false)),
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
    let (jobs, worker, _control_rx) = spawn_worker(&ring, &counters);

    let (chunk_tx, chunk_rx) = mpsc::channel();
    ring.begin(7);
    jobs.send(PlayJob {
        play: play(7),
        format: PlayFormat::Pcm16k,
        chunks: chunk_rx,
        flush_generation: 0,
        cancelled: Arc::new(AtomicBool::new(false)),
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
fn stalled_finite_utterance_reports_buffer_error_and_aborts_without_finishing() {
    let ring = Arc::new(OutputRing::new());
    let counters = Arc::new(Counters::new());
    let (jobs, worker, control_rx) = spawn_worker(&ring, &counters);
    let (chunk_tx, chunk_rx) = mpsc::channel();
    let id = 12;
    ring.begin(id);
    jobs.send(PlayJob {
        play: play(id),
        format: PlayFormat::Pcm16k,
        chunks: chunk_rx,
        flush_generation: 0,
        cancelled: Arc::new(AtomicBool::new(false)),
    })
    .unwrap();
    chunk_tx
        .send(vec![0; (crate::protocol::SAMPLE_RATE as usize * 2 + 1) * 2])
        .unwrap();
    drop(chunk_tx);
    drop(jobs);
    worker.join().unwrap();

    let mut pulled = vec![0; crate::protocol::SAMPLE_RATE as usize * 2];
    assert_eq!(ring.pull(&mut pulled), 0, "incomplete prefix is aborted");
    assert!(ring.take_finished().is_empty());
    assert_eq!(ring.tracked_utterance_count(), 0);
    assert_eq!(ring.take_retired(), vec![id]);

    let error: ControlOut = serde_json::from_slice(&control_rx.try_recv().unwrap()[5..]).unwrap();
    assert_eq!(
        error,
        ControlOut::Error {
            message: "utterance 12 exceeded the playback buffer".into(),
            play: Some(play(id)),
        }
    );
}

#[test]
fn cancelled_chunk_pipe_never_finishes_its_partial_utterance() {
    let ring = Arc::new(OutputRing::new());
    let counters = Arc::new(Counters::new());
    let (jobs, worker, control_rx) = spawn_worker(&ring, &counters);
    let (chunk_tx, chunk_rx) = mpsc::channel();
    let cancelled = Arc::new(AtomicBool::new(false));
    let id = 13;
    ring.begin(id);
    jobs.send(PlayJob {
        play: play(id),
        format: PlayFormat::Pcm16k,
        chunks: chunk_rx,
        flush_generation: 0,
        cancelled: Arc::clone(&cancelled),
    })
    .unwrap();
    chunk_tx.send(vec![0; 320]).unwrap();
    cancelled.store(true, Ordering::Release);
    drop(chunk_tx); // the same sender drop as a saturated chunk pipe
    drop(jobs);
    worker.join().unwrap();

    assert_eq!(ring.depth_samples(), 0);
    assert!(
        ring.take_finished().is_empty(),
        "incomplete audio must not play"
    );
    assert!(
        control_rx.try_recv().is_err(),
        "decoder must not send played"
    );
}

#[test]
fn stale_queued_job_is_skipped_entirely() {
    let ring = Arc::new(OutputRing::new());
    let counters = Arc::new(Counters::new());
    counters.flush_epoch.store(5, Ordering::Relaxed);
    let (jobs, worker, _control_rx) = spawn_worker(&ring, &counters);
    let (chunk_tx, chunk_rx) = mpsc::channel();
    chunk_tx.send(vec![1u8, 0, 2, 0]).unwrap();
    drop(chunk_tx);
    jobs.send(PlayJob {
        play: play(3),
        format: PlayFormat::Pcm16k,
        chunks: chunk_rx,
        flush_generation: 4, // older than the current counter → dead on arrival
        cancelled: Arc::new(AtomicBool::new(false)),
    })
    .unwrap();
    drop(jobs);
    worker.join().unwrap();
    assert_eq!(ring.depth_samples(), 0);
    assert!(ring.take_finished().is_empty());
}
