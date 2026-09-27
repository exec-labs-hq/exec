use crate::duplex::{make_rings, run_output_pump, Counters, SideSpec};
use crate::output::Outbox;
use crate::playback::{admit, queue_chunk, ActivePlays, MAX_ACTIVE_PLAYS};
use crate::protocol::{ControlOut, PlayFormat, PlayIdentity, MSG_CONTROL, SAMPLE_RATE};
use crate::ring::OutputRing;
use ringbuf::traits::{Consumer, Observer, Producer};
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::{Duration, Instant};

#[test]
fn truncated_utterance_never_emits_played_from_output_pump() {
    let spec = SideSpec {
        name: "test".into(),
        rate: SAMPLE_RATE,
        channels: 1,
    };
    let ring = Arc::new(OutputRing::new());
    let counters = Arc::new(Counters::new());
    let ((_in_prod, _in_cons), (dev_prod, mut dev_cons), (far_prod, _far_cons)) =
        make_rings(&spec, &spec);
    let (out_tx, terminal_rx, control_rx, _realtime_rx) = Outbox::test(Arc::clone(&counters));
    let (terminal_lifecycle_tx, _terminal_lifecycle_rx) = std::sync::mpsc::sync_channel(16);
    let pump = {
        let ring = Arc::clone(&ring);
        let counters = Arc::clone(&counters);
        std::thread::spawn(move || {
            run_output_pump(
                spec,
                ring,
                counters,
                dev_prod,
                far_prod,
                out_tx,
                terminal_lifecycle_tx,
            )
        })
    };

    let id = 23;
    ring.begin(id);
    ring.push(id, &vec![1; SAMPLE_RATE as usize * 2 + 1]);
    ring.finish(id);

    let deadline = Instant::now() + Duration::from_secs(2);
    let mut sink = [0.0; 1024];
    while ring.depth_samples() > 0 && Instant::now() < deadline {
        let drained = dev_cons.pop_slice(&mut sink);
        counters
            .samples_played
            .fetch_add(drained as u64, Ordering::Relaxed);
        std::thread::sleep(Duration::from_millis(1));
    }
    assert_eq!(ring.depth_samples(), 0, "retained prefix must drain");
    std::thread::sleep(Duration::from_millis(20));

    counters.run.store(false, Ordering::Relaxed);
    pump.join().unwrap();

    for message in terminal_rx.try_iter().chain(control_rx.try_iter()) {
        if message[4] == MSG_CONTROL {
            let control: ControlOut = serde_json::from_slice(&message[5..]).unwrap();
            assert_ne!(
                control,
                ControlOut::Played {
                    play: PlayIdentity { id, generation: 1 }
                }
            );
        }
    }
}

#[test]
fn zero_audio_plays_reach_terminal_lane_and_release_every_lifecycle_slot() {
    let spec = SideSpec {
        name: "test".into(),
        rate: SAMPLE_RATE,
        channels: 1,
    };
    let ring = Arc::new(OutputRing::new());
    let counters = Arc::new(Counters::new());
    let ((_in_prod, _in_cons), (dev_prod, _dev_cons), (far_prod, _far_cons)) =
        make_rings(&spec, &spec);
    let (out_tx, terminal_rx, _control_rx, _realtime_rx) = Outbox::test(Arc::clone(&counters));
    let (terminal_lifecycle_tx, terminal_lifecycle_rx) =
        std::sync::mpsc::sync_channel(MAX_ACTIVE_PLAYS);

    let expected: Vec<PlayIdentity> = (1..=MAX_ACTIVE_PLAYS as u64)
        .map(|generation| PlayIdentity { id: 29, generation })
        .collect();
    for play in &expected {
        ring.begin(*play);
        ring.finish(*play);
    }

    let pump = {
        let ring = Arc::clone(&ring);
        let counters = Arc::clone(&counters);
        std::thread::spawn(move || {
            run_output_pump(
                spec,
                ring,
                counters,
                dev_prod,
                far_prod,
                out_tx,
                terminal_lifecycle_tx,
            )
        })
    };

    let deadline = Instant::now() + Duration::from_secs(2);
    let mut played = Vec::new();
    while played.len() < MAX_ACTIVE_PLAYS && Instant::now() < deadline {
        while let Ok(message) = terminal_rx.try_recv() {
            assert_eq!(message[4], MSG_CONTROL);
            let control: ControlOut = serde_json::from_slice(&message[5..]).unwrap();
            match control {
                ControlOut::Played { play } => played.push(play),
                unexpected => panic!("expected played terminal, got {unexpected:?}"),
            }
        }
        std::thread::sleep(Duration::from_millis(5));
    }

    counters.run.store(false, Ordering::Relaxed);
    pump.join().unwrap();

    assert_eq!(played, expected);
    assert_eq!(
        terminal_lifecycle_rx.try_iter().collect::<Vec<_>>(),
        expected
    );
}

#[test]
fn aborted_plays_release_slots_while_device_ring_is_full() {
    let spec = SideSpec {
        name: "test".into(),
        rate: SAMPLE_RATE,
        channels: 1,
    };
    let ring = Arc::new(OutputRing::new());
    let counters = Arc::new(Counters::new());
    let ((_in_prod, _in_cons), (mut dev_prod, _dev_cons), (far_prod, _far_cons)) =
        make_rings(&spec, &spec);
    let device_capacity = dev_prod.vacant_len();
    assert_eq!(
        dev_prod.push_slice(&vec![0.0; device_capacity]),
        device_capacity,
        "the pump must observe a stalled, full device ring"
    );
    assert_eq!(dev_prod.vacant_len(), 0);

    let (out_tx, terminal_rx, _control_rx, _realtime_rx) = Outbox::test(Arc::clone(&counters));
    let (terminal_lifecycle_tx, terminal_lifecycle_rx) =
        std::sync::mpsc::sync_channel(MAX_ACTIVE_PLAYS);
    // Keep decoder jobs queued so this test isolates active-slot retirement
    // rather than the separate decoder-work queue bound.
    let (job_tx, _job_rx) = std::sync::mpsc::sync_channel(MAX_ACTIVE_PLAYS + 1);
    let mut active = ActivePlays::new();
    let plays: Vec<PlayIdentity> = (1..=MAX_ACTIVE_PLAYS as u64)
        .map(|generation| PlayIdentity { id: 41, generation })
        .collect();

    for play in &plays {
        admit(*play, PlayFormat::Pcm16k, 0, &ring, &mut active, &job_tx).unwrap();
        for _ in 0..32 {
            assert!(queue_chunk(*play, vec![0; 2], &ring, &mut active).is_none());
        }
        let error = queue_chunk(*play, vec![0; 2], &ring, &mut active)
            .expect("the full chunk pipe must abort the active play");
        assert!(out_tx
            .send_terminal(crate::protocol::encode_control_out(&error))
            .is_ok());
    }

    let terminal_errors: Vec<PlayIdentity> = terminal_rx
        .try_iter()
        .map(
            |message| match serde_json::from_slice::<ControlOut>(&message[5..]).unwrap() {
                ControlOut::Error {
                    play: Some(play), ..
                } => play,
                unexpected => panic!("expected terminal error, got {unexpected:?}"),
            },
        )
        .collect();
    assert_eq!(
        terminal_errors, plays,
        "each aborted play has one terminal error"
    );

    let pump = {
        let ring = Arc::clone(&ring);
        let counters = Arc::clone(&counters);
        std::thread::spawn(move || {
            run_output_pump(
                spec,
                ring,
                counters,
                dev_prod,
                far_prod,
                out_tx,
                terminal_lifecycle_tx,
            )
        })
    };

    let deadline = Instant::now() + Duration::from_millis(250);
    let mut retired = Vec::new();
    while retired.len() < MAX_ACTIVE_PLAYS && Instant::now() < deadline {
        retired.extend(terminal_lifecycle_rx.try_iter());
        std::thread::sleep(Duration::from_millis(5));
    }

    counters.run.store(false, Ordering::Relaxed);
    pump.join().unwrap();

    assert_eq!(
        retired, plays,
        "terminal errors must release every active slot without device consumption"
    );
    for play in retired {
        active.complete(play);
    }
    assert_eq!(
        admit(
            PlayIdentity {
                id: 41,
                generation: MAX_ACTIVE_PLAYS as u64 + 1,
            },
            PlayFormat::Pcm16k,
            0,
            &ring,
            &mut active,
            &job_tx,
        ),
        Ok(())
    );
}
