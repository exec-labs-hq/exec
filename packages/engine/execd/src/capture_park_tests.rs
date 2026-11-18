use super::*;
use crate::duplex::Counters;
use std::sync::{Arc, Mutex};

#[derive(Default)]
struct Log {
    pauses: u32,
    resumes: u32,
    fail_pause: bool,
    fail_resume: bool,
}

struct FakeGate(Arc<Mutex<Log>>);

impl InputGate for FakeGate {
    fn pause(&mut self) -> Result<(), String> {
        let mut log = self.0.lock().unwrap();
        if log.fail_pause {
            return Err("pause refused".into());
        }
        log.pauses += 1;
        Ok(())
    }
    fn resume(&mut self) -> Result<(), String> {
        let mut log = self.0.lock().unwrap();
        log.resumes += 1;
        if log.fail_resume {
            return Err("resume refused".into());
        }
        Ok(())
    }
}

struct Rig {
    park: CapturePark,
    log: Arc<Mutex<Log>>,
    counters: Arc<Counters>,
    out: Outbox,
    control: std::sync::mpsc::Receiver<Vec<u8>>,
    ring: OutputRing,
    config: ConfigPatch,
    t0: Instant,
}

fn rig(enabled: bool) -> Rig {
    let log = Arc::new(Mutex::new(Log::default()));
    let counters = Arc::new(Counters::new());
    let (out, _terminal, control, _realtime) = Outbox::test(Arc::clone(&counters));
    let t0 = Instant::now();
    Rig {
        park: CapturePark::new(enabled, Box::new(FakeGate(Arc::clone(&log))), t0),
        log,
        counters,
        out,
        control,
        ring: OutputRing::new(),
        config: ConfigPatch::default(),
        t0,
    }
}

impl Rig {
    fn at(&self, secs: f64) -> Instant {
        self.t0 + Duration::from_secs_f64(secs)
    }
    fn patch(&mut self, patch: ConfigPatch, secs: f64) {
        self.config.apply(&patch);
        let now = self.at(secs);
        self.park.on_config(&patch, &self.counters, &self.out, now);
    }
    fn tick(&mut self, secs: f64, no_active_plays: bool) {
        let quiet = Quiet {
            config: &self.config,
            no_active_plays,
            ring: &self.ring,
        };
        self.park
            .tick(&quiet, &self.counters, &self.out, self.at(secs));
    }
    fn muted(&mut self, secs: f64) {
        self.patch(
            ConfigPatch {
                muted: Some(true),
                ..Default::default()
            },
            secs,
        );
    }
    fn parked(&self) -> bool {
        self.counters.capture_parked.load(Ordering::Acquire)
    }
    fn messages(&self) -> Vec<String> {
        self.control
            .try_iter()
            .map(|bytes| String::from_utf8_lossy(&bytes).into_owned())
            .collect()
    }
}

#[test]
fn a_muted_quiet_engine_parks_only_after_the_quiet_period() {
    let mut rig = rig(true);
    rig.muted(0.0);
    rig.tick(1.9, true);
    assert!(
        !rig.parked(),
        "the device tail and far-end reference have not drained yet"
    );
    rig.tick(2.0, true);
    assert!(rig.parked() && rig.park.is_parked());
    assert_eq!(rig.log.lock().unwrap().pauses, 1);
}

#[test]
fn nothing_parks_unless_every_condition_holds() {
    let mut rig = rig(true);
    rig.tick(60.0, true);
    assert!(!rig.parked(), "capture was never explicitly muted");
    rig.muted(60.0);
    rig.tick(70.0, false);
    assert!(!rig.parked(), "an utterance is still active");
    rig.patch(
        ConfigPatch {
            watch_speech: Some(true),
            ..Default::default()
        },
        70.0,
    );
    rig.tick(80.0, true);
    assert!(
        !rig.parked(),
        "the post-release watch_speech window is open"
    );
    rig.patch(
        ConfigPatch {
            watch_speech: Some(false),
            ..Default::default()
        },
        80.0,
    );
    let play = crate::protocol::PlayIdentity {
        id: 1,
        generation: 1,
    };
    rig.ring.begin(play);
    rig.ring.push(play, &[1; 160]);
    rig.tick(90.0, true);
    assert!(!rig.parked(), "audio is still queued in the output ring");
}

#[test]
fn switch_off_never_parks_or_touches_the_device() {
    let mut rig = rig(false);
    rig.muted(0.0);
    rig.tick(600.0, true);
    assert!(!rig.parked());
    assert_eq!(rig.log.lock().unwrap().pauses, 0);
    rig.park
        .before_playback(&rig.counters, &rig.out, rig.at(601.0));
    assert_eq!(rig.log.lock().unwrap().resumes, 0);
}

#[test]
fn unmuting_or_watching_speech_wakes_before_the_patch_reaches_the_detector() {
    for patch in [
        ConfigPatch {
            muted: Some(false),
            ..Default::default()
        },
        ConfigPatch {
            watch_speech: Some(true),
            ..Default::default()
        },
    ] {
        let mut rig = rig(true);
        rig.muted(0.0);
        rig.tick(3.0, true);
        assert!(rig.parked());
        let epoch = rig.counters.capture_epoch.load(Ordering::Acquire);
        rig.patch(patch, 4.0);
        assert!(!rig.parked());
        assert_eq!(
            rig.counters.capture_epoch.load(Ordering::Acquire),
            epoch + 1,
            "the pump must realign"
        );
        assert_eq!(rig.log.lock().unwrap().resumes, 1);
    }
}

#[test]
fn playback_wakes_the_microphone_before_it_starts_and_restarts_the_quiet_period() {
    let mut rig = rig(true);
    rig.muted(0.0);
    rig.tick(3.0, true);
    rig.park
        .before_playback(&rig.counters, &rig.out, rig.at(4.0));
    assert!(!rig.parked());
    assert_eq!(rig.log.lock().unwrap().resumes, 1);
    rig.tick(5.0, true);
    assert!(
        !rig.parked(),
        "the quiet period restarted at the playback request"
    );
    rig.tick(6.0, true);
    assert!(rig.parked(), "and it parks again once quiet");
}

#[test]
fn a_wake_while_awake_is_a_no_op() {
    let mut rig = rig(true);
    rig.park
        .before_playback(&rig.counters, &rig.out, rig.at(1.0));
    assert_eq!(rig.counters.capture_epoch.load(Ordering::Acquire), 0);
    assert_eq!(rig.log.lock().unwrap().resumes, 0);
}

#[test]
fn a_wall_clock_heartbeat_keeps_the_engine_visibly_alive_while_parked() {
    let mut rig = rig(true);
    rig.muted(0.0);
    rig.tick(2.0, true);
    assert!(rig.messages().is_empty());
    rig.tick(6.9, true);
    assert!(rig.messages().is_empty(), "not before five seconds");
    rig.tick(7.0, true);
    let sent = rig.messages();
    assert_eq!(sent.len(), 1);
    assert!(sent[0].contains("\"t\":\"metrics\""));
    rig.tick(9.0, true);
    assert!(rig.messages().is_empty());
    rig.tick(12.0, true);
    assert_eq!(rig.messages().len(), 1);
}

#[test]
fn a_device_that_refuses_to_pause_stays_awake_and_reports_it() {
    let mut rig = rig(true);
    rig.log.lock().unwrap().fail_pause = true;
    rig.muted(0.0);
    rig.tick(3.0, true);
    assert!(!rig.parked() && !rig.park.is_parked());
    assert!(rig
        .messages()
        .iter()
        .any(|m| m.contains("failed to pause microphone input")));
    rig.tick(4.0, true);
    assert_eq!(
        rig.log.lock().unwrap().pauses,
        0,
        "retries only after another quiet period"
    );
}

#[test]
fn a_device_that_refuses_to_resume_fails_safe_and_never_parks_again() {
    let mut rig = rig(true);
    rig.muted(0.0);
    rig.tick(3.0, true);
    rig.log.lock().unwrap().fail_resume = true;
    rig.patch(
        ConfigPatch {
            muted: Some(false),
            ..Default::default()
        },
        4.0,
    );
    assert!(!rig.parked(), "the pump is running again either way");
    assert!(rig
        .messages()
        .iter()
        .any(|m| m.contains("failed to resume microphone input")));
    rig.muted(5.0);
    rig.tick(100.0, true);
    assert!(!rig.parked(), "parking is disabled after a failed resume");
}

#[test]
fn switch_values_follow_the_shared_contract() {
    let path = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../core/src/exec-protocol/lifecycle-switch.cases.json"
    );
    let doc: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(path).expect("cases file")).expect("json");
    let cases = doc["cases"].as_array().expect("cases");
    assert!(cases.len() >= 20, "the shared table must not be emptied");
    for case in cases {
        // The engine has one switch and no tri-state: invalid and off both mean "not parking".
        let expected = case["expect"] == "on";
        let default_on = case["defaultOn"].as_bool().expect("defaultOn");
        assert_eq!(
            switch_enabled(case["raw"].as_str(), default_on),
            expected,
            "{case}"
        );
    }
}
