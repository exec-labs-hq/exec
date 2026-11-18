//! Waveform onset across park, wake and unmute, through the real pump and the real state machine.
//!
//! The claim under test is narrow: audio that reaches the input ring after a wake is shipped with
//! the same onset and energy as audio that reaches a pump that never parked, and nothing that was
//! captured before or while parked is shipped after the wake. What this cannot show is the time a
//! real device needs to start delivering samples after `resume`; that is hardware, not engine, and
//! needs the attended run. The test waits a few milliseconds after the wake before it feeds the
//! tone, which is how a device behaves: its first callback is never earlier than that.
use super::{CapturePark, InputGate, Quiet};
use crate::duplex::{Counters, SideSpec};
use crate::output::Outbox;
use crate::protocol::{ConfigPatch, FRAME_BYTES, MSG_FRAME};
use crate::ring::OutputRing;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::{Duration, Instant};

struct Gate;

impl InputGate for Gate {
    fn pause(&mut self) -> Result<(), String> {
        Ok(())
    }
    fn resume(&mut self) -> Result<(), String> {
        Ok(())
    }
}

const TONE_MS: usize = 400;
const AMPLITUDE: f32 = 0.5;
/// First shipped sample louder than this counts as the onset.
const ONSET_LEVEL: i16 = 1500;

struct Rig {
    counters: Arc<Counters>,
    out: Outbox,
    realtime: std::sync::mpsc::Receiver<Vec<u8>>,
    producer: ringbuf::HeapProd<f32>,
    pump: Option<std::thread::JoinHandle<()>>,
    spec: SideSpec,
    _keep: (ringbuf::HeapProd<f32>, ringbuf::HeapProd<i16>),
}

fn tone(ms: usize, spec: &SideSpec) -> Vec<f32> {
    let n = spec.rate as usize * ms / 1000;
    (0..n)
        .map(|i| {
            AMPLITUDE * (2.0 * std::f32::consts::PI * 1000.0 * i as f32 / spec.rate as f32).sin()
        })
        .collect()
}

impl Rig {
    fn start() -> Self {
        let counters = Arc::new(Counters::new());
        let (out, _terminal, _control, realtime) = Outbox::test(Arc::clone(&counters));
        let spec = crate::replay::loopback_spec();
        let ((producer, in_cons), (dev_prod, _dev_cons), (far_prod, far_cons)) =
            crate::duplex::make_rings(&spec, &spec);
        let ring = Arc::new(OutputRing::new());
        let pump = {
            let (counters, out, spec) = (Arc::clone(&counters), out.clone(), spec.clone());
            std::thread::spawn(move || {
                crate::duplex::run_capture_pump(
                    spec,
                    ring,
                    counters,
                    in_cons,
                    far_cons,
                    crate::aec::create_backend(),
                    None,
                    out,
                )
            })
        };
        Self {
            counters,
            out,
            realtime,
            producer,
            pump: Some(pump),
            spec,
            _keep: (dev_prod, far_prod),
        }
    }

    fn feed(&mut self, samples: &[f32]) {
        use ringbuf::traits::Producer;
        assert_eq!(
            self.producer.push_slice(samples),
            samples.len(),
            "the input ring took everything"
        );
    }

    /// Everything shipped within `ms`, as 16-bit samples.
    fn shipped_within(&self, ms: u64) -> Vec<i16> {
        std::thread::sleep(Duration::from_millis(ms));
        let mut pcm = Vec::new();
        for message in self.realtime.try_iter() {
            assert_eq!(message[4], MSG_FRAME);
            let payload = &message[5..];
            assert_eq!(payload.len(), FRAME_BYTES);
            pcm.extend(
                payload
                    .as_chunks::<2>()
                    .0
                    .iter()
                    .map(|b| i16::from_le_bytes(*b)),
            );
        }
        pcm
    }

    fn stop(mut self) {
        self.counters.stop();
        if let Some(pump) = self.pump.take() {
            pump.join().unwrap();
        }
    }
}

fn onset(pcm: &[i16]) -> Option<usize> {
    pcm.iter().position(|s| s.abs() > ONSET_LEVEL)
}

fn energy(pcm: &[i16]) -> f64 {
    pcm.iter().map(|s| (*s as f64).powi(2)).sum()
}

#[test]
fn a_tone_after_a_wake_ships_with_the_same_onset_and_energy_as_one_that_never_parked() {
    // Baseline: a pump that never parked.
    let mut baseline = Rig::start();
    let burst = tone(TONE_MS, &baseline.spec);
    baseline.feed(&burst);
    let reference = baseline.shipped_within(900);
    baseline.stop();
    let base_onset = onset(&reference).expect("the baseline tone is heard");

    // Parked: stale audio while parked, then wake, then the same tone.
    let mut rig = Rig::start();
    let stale = tone(200, &rig.spec);
    let t0 = Instant::now();
    let mut park = CapturePark::new(true, Box::new(Gate), t0);
    let mut config = ConfigPatch {
        muted: Some(true),
        ..Default::default()
    };
    park.on_config(&config, &rig.counters, &rig.out, t0);
    let ring = OutputRing::new();
    let quiet = Quiet {
        config: &config,
        no_active_plays: true,
        ring: &ring,
    };
    park.tick(&quiet, &rig.counters, &rig.out, t0 + Duration::from_secs(3));
    assert!(
        rig.counters.capture_parked.load(Ordering::Acquire),
        "the engine parked"
    );
    std::thread::sleep(Duration::from_millis(30));
    rig.feed(&stale);
    std::thread::sleep(Duration::from_millis(40));
    let _ = rig.shipped_within(0);
    config.muted = Some(false);
    park.on_config(
        &config,
        &rig.counters,
        &rig.out,
        t0 + Duration::from_secs(4),
    );
    assert!(
        !rig.counters.capture_parked.load(Ordering::Acquire),
        "the unmute woke it"
    );
    std::thread::sleep(Duration::from_millis(8)); // a device's first callback is never sooner
    rig.feed(&burst);
    let woken = rig.shipped_within(900);
    rig.stop();

    let woken_onset = onset(&woken).expect("the tone after the wake is heard");
    assert_eq!(
        woken.len(),
        reference.len(),
        "the same number of frames is shipped"
    );
    let worst = woken
        .iter()
        .zip(&reference)
        .map(|(a, b)| (*a as i32 - *b as i32).abs())
        .max()
        .unwrap_or(0);
    assert!(
        worst <= 8,
        "the shipped stream equals a pump that never parked (worst difference {worst}): nothing stale leaked and nothing was lost"
    );
    assert!(
        woken_onset.abs_diff(base_onset) <= 24,
        "onset after a wake ({woken_onset}) matches a pump that never parked ({base_onset}), within 1 ms"
    );
    let (a, b) = (energy(&reference), energy(&woken));
    assert!(
        (a - b).abs() / a < 0.05,
        "the tone loses no energy across a park and wake: {a:.0} vs {b:.0}"
    );
}
