//! The real capture pump against parking, sub-tick wake races, and cold-wake AEC alignment.
use super::{CapturePark, NoDevice, Quiet};
use crate::aec::{AecBackend, NoneAec, AEC_BLOCK};
use crate::duplex::Counters;
use crate::output::Outbox;
use crate::protocol::{AecKind, ConfigPatch, FRAME_BYTES, MSG_FRAME, SAMPLE_RATE};
use crate::ring::OutputRing;
use ringbuf::traits::Producer;
use ringbuf::{HeapCons, HeapProd};
use std::sync::atomic::Ordering;
use std::sync::{Arc, Barrier, Mutex};
use std::time::{Duration, Instant};

struct RecordingAec(Arc<Mutex<Vec<i16>>>);

impl AecBackend for RecordingAec {
    fn kind(&self) -> AecKind {
        AecKind::None
    }
    fn process_render(&mut self, block: &[i16; AEC_BLOCK]) {
        self.0.lock().unwrap().push(block[0]);
    }
    fn process_capture(&mut self, _block: &mut [i16; AEC_BLOCK]) {}
}

struct PumpRig {
    counters: Arc<Counters>,
    out: Outbox,
    realtime: std::sync::mpsc::Receiver<Vec<u8>>,
    in_prod: Option<HeapProd<f32>>,
    dev_cons: Option<HeapCons<f32>>,
    far_prod: HeapProd<i16>,
    _dev_prod: HeapProd<f32>,
    pump: Option<std::thread::JoinHandle<()>>,
    park: CapturePark,
    t0: Instant,
}

impl PumpRig {
    fn start(aec: Box<dyn AecBackend>) -> Self {
        let counters = Arc::new(Counters::new());
        let (out, _terminal, _control, realtime) = Outbox::test(Arc::clone(&counters));
        let spec = crate::replay::loopback_spec();
        let ((in_prod, in_cons), (dev_prod, dev_cons), (far_prod, far_cons)) =
            crate::duplex::make_rings(&spec, &spec);
        let ring = Arc::new(OutputRing::new());
        let pump = {
            let (counters, out) = (Arc::clone(&counters), out.clone());
            std::thread::spawn(move || {
                crate::duplex::run_capture_pump(
                    spec, ring, counters, in_cons, far_cons, aec, None, out,
                )
            })
        };
        let t0 = Instant::now();
        Self {
            counters,
            out,
            realtime,
            in_prod: Some(in_prod),
            dev_cons: Some(dev_cons),
            far_prod,
            _dev_prod: dev_prod,
            pump: Some(pump),
            park: CapturePark::new(true, Box::new(NoDevice), t0),
            t0,
        }
    }

    fn push_in(&mut self, s: &[f32]) {
        assert_eq!(self.in_prod.as_mut().unwrap().push_slice(s), s.len());
    }

    fn push_far(&mut self, s: &[i16]) {
        assert_eq!(self.far_prod.push_slice(s), s.len());
    }

    fn set_muted(&mut self, muted: bool, at_secs: u64) -> ConfigPatch {
        let cfg = ConfigPatch {
            muted: Some(muted),
            ..Default::default()
        };
        self.park.on_config(
            &cfg,
            &self.counters,
            &self.out,
            self.t0 + Duration::from_secs(at_secs),
        );
        cfg
    }

    fn park_now(&mut self) {
        let cfg = self.set_muted(true, 0);
        let ring = OutputRing::new();
        let q = Quiet {
            config: &cfg,
            no_active_plays: true,
            ring: &ring,
        };
        self.park.tick(
            &q,
            &self.counters,
            &self.out,
            self.t0 + Duration::from_secs(3),
        );
        assert!(self.counters.capture_parked.load(Ordering::Acquire));
    }

    fn wake_playback(&mut self) {
        self.park
            .before_playback(&self.counters, &self.out, self.t0 + Duration::from_secs(4));
    }

    fn unmute(&mut self) {
        self.set_muted(false, 4);
    }

    fn frames_within(&self, ms: u64) -> usize {
        std::thread::sleep(Duration::from_millis(ms));
        self.realtime.try_iter().count()
    }

    fn drain_pcm(&self, pcm: &mut Vec<i16>) {
        for msg in self.realtime.try_iter() {
            assert_eq!((msg[4], msg[5..].len()), (MSG_FRAME, FRAME_BYTES));
            let chunks = msg[5..].as_chunks::<2>().0;
            pcm.extend(chunks.iter().map(|b| i16::from_le_bytes(*b)));
        }
    }

    fn stop(mut self) -> Vec<i16> {
        self.counters.stop();
        self.pump.take().unwrap().join().unwrap();
        let mut pcm = Vec::new();
        self.drain_pcm(&mut pcm);
        pcm
    }
}

#[test]
fn the_real_capture_pump_stops_while_parked_and_resumes_after_a_wake() {
    let mut rig = PumpRig::start(crate::aec::create_backend());
    let loopback = crate::replay::spawn_loopback(
        Arc::clone(&rig.counters),
        rig.dev_cons.take().unwrap(),
        rig.in_prod.take().unwrap(),
    );
    assert!(rig.frames_within(400) >= 3, "awake capture ships frames");

    rig.park_now();
    std::thread::sleep(Duration::from_millis(60));
    let _ = rig.realtime.try_iter().count();
    let captured = rig.counters.frames_captured.load(Ordering::Relaxed);
    assert_eq!(rig.frames_within(300), 0, "a parked pump ships nothing");
    assert_eq!(
        rig.counters.frames_captured.load(Ordering::Relaxed),
        captured
    );

    rig.wake_playback();
    assert!(
        rig.frames_within(400) >= 3,
        "a woken pump ships frames again"
    );
    let _ = rig.stop();
    loopback.join().unwrap();
}

#[test]
fn preemption_after_park_load_cannot_wipe_post_wake_capture_or_far_reference() {
    let renders = Arc::new(Mutex::new(Vec::new()));
    let mut rig = PumpRig::start(Box::new(RecordingAec(Arc::clone(&renders))));
    let hit = Arc::new(Barrier::new(2));
    let h = Arc::clone(&hit);
    *rig.counters.park_check_hook.lock().unwrap() = Some(Box::new(move || {
        h.wait();
        std::thread::sleep(Duration::from_millis(25));
    }));
    rig.park_now();
    hit.wait();
    rig.wake_playback();
    rig.push_far(&[4200i16; 1280]);
    rig.push_in(&[0.5f32; 1280]);
    let _ = rig.realtime.recv_timeout(Duration::from_secs(2)).unwrap();
    std::thread::sleep(Duration::from_millis(40));
    assert!(rig.stop().iter().any(|s| *s > 8_000), "mic onset wiped");
    assert!(renders.lock().unwrap().contains(&4200), "far ref wiped");
}

#[test]
fn fast_sub_tick_park_and_wake_wipes_pre_park_stale_input() {
    let mut rig = PumpRig::start(Box::new(NoneAec));
    rig.push_in(&[0.0f32; 1280]);
    let _ = rig.realtime.recv_timeout(Duration::from_secs(2)).unwrap();
    let _ = rig.realtime.try_iter().count();
    rig.push_in(&[0.75f32; 640]);
    rig.park_now();
    rig.unmute();
    rig.push_in(&[0.0f32; 1600]);
    let _ = rig.realtime.recv_timeout(Duration::from_secs(2)).unwrap();
    std::thread::sleep(Duration::from_millis(40));
    let peak = rig
        .stop()
        .into_iter()
        .map(i16::unsigned_abs)
        .max()
        .unwrap_or(0);
    assert!(peak < 500, "pre-park stale audio leaked (peak {peak})");
}

#[test]
fn post_wake_mic_spinup_lag_does_not_leave_aec_render_80ms_behind() {
    let renders = Arc::new(Mutex::new(Vec::new()));
    let mut rig = PumpRig::start(Box::new(RecordingAec(Arc::clone(&renders))));
    rig.park_now();
    std::thread::sleep(Duration::from_millis(20));
    rig.wake_playback();
    for step in 1..=8i16 {
        rig.push_far(&[step * 100; AEC_BLOCK]);
        std::thread::sleep(Duration::from_millis(10));
    }
    for step in 9..=12i16 {
        rig.push_far(&[step * 100; AEC_BLOCK]);
        rig.push_in(&[0.25f32; AEC_BLOCK]);
        std::thread::sleep(Duration::from_millis(8));
    }
    let _ = rig.realtime.recv_timeout(Duration::from_secs(2)).unwrap();
    let _ = rig.stop();
    let seen = renders.lock().unwrap().clone();
    assert!(
        seen.first().copied().unwrap_or(0) >= 800,
        "lagged: {seen:?}"
    );
    if crate::aec::create_backend().kind() == AecKind::Webrtc {
        assert_webrtc_cancels_after_spinup_lead();
    }
}

fn assert_webrtc_cancels_after_spinup_lead() {
    use ringbuf::traits::Observer;
    let mut rig = PumpRig::start(crate::aec::create_backend());
    rig.park_now();
    std::thread::sleep(Duration::from_millis(20));
    rig.wake_playback();

    let block_at = |idx: usize| -> [i16; AEC_BLOCK] {
        std::array::from_fn(|i| {
            let t = (idx * AEC_BLOCK + i) as f32 / SAMPLE_RATE as f32;
            ((t * 320.0 * std::f32::consts::TAU).sin() * 12_000.0) as i16
        })
    };
    for idx in 0..8 {
        rig.push_far(&block_at(idx));
    }
    std::thread::sleep(Duration::from_millis(20));
    let mut samples = Vec::new();
    let deadline = Instant::now() + Duration::from_secs(5);
    for idx in 8..268 {
        while rig.in_prod.as_ref().unwrap().occupied_len() >= 8 * AEC_BLOCK
            || rig.far_prod.occupied_len() >= 16 * AEC_BLOCK
        {
            rig.drain_pcm(&mut samples);
            assert!(Instant::now() < deadline, "capture pump stalled under load");
            std::thread::sleep(Duration::from_millis(2));
        }
        rig.push_far(&block_at(idx));
        let echo: [f32; AEC_BLOCK] = block_at(idx - 2).map(|s| (s as f32 / 32768.0) * 0.5);
        rig.push_in(&echo);
        rig.drain_pcm(&mut samples);
    }
    while rig.in_prod.as_ref().unwrap().occupied_len() > 0 {
        rig.drain_pcm(&mut samples);
        assert!(Instant::now() < deadline, "capture pump failed to drain");
        std::thread::sleep(Duration::from_millis(2));
    }
    std::thread::sleep(Duration::from_millis(20));
    samples.extend(rig.stop());
    let tail = &samples[samples.len().saturating_sub(6_400)..];
    let rms = (tail
        .iter()
        .map(|s| (*s as f64 / 32768.0).powi(2))
        .sum::<f64>()
        / tail.len().max(1) as f64)
        .sqrt();
    assert!(rms < 0.05, "anti-causal lag broke AEC3: tail rms {rms:.4}");
}
