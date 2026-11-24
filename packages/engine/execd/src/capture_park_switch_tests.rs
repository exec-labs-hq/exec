use super::*;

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
        let expected = case["expect"] == "on";
        let default_on = case["defaultOn"].as_bool().expect("defaultOn");
        assert_eq!(
            switch_enabled(case["raw"].as_str(), default_on),
            expected,
            "{case}"
        );
    }
}

#[test]
fn listening_for_the_wake_phrase_keeps_the_microphone_running_until_it_stops() {
    struct NoopGate;
    impl InputGate for NoopGate {
        fn pause(&mut self) -> Result<(), String> {
            Ok(())
        }
        fn resume(&mut self) -> Result<(), String> {
            Ok(())
        }
    }
    let counters = std::sync::Arc::new(crate::duplex::Counters::new());
    let (out, _t, _c, _r) = Outbox::test(std::sync::Arc::clone(&counters));
    let ring = OutputRing::new();
    let t0 = Instant::now();
    let mut park = CapturePark::new(true, Box::new(NoopGate), t0);
    let mut config = ConfigPatch {
        muted: Some(true),
        wake_listen: Some(true),
        ..Default::default()
    };
    park.on_config(&config, &counters, &out, t0);
    park.tick(
        &Quiet {
            config: &config,
            no_active_plays: true,
            ring: &ring,
        },
        &counters,
        &out,
        t0 + Duration::from_secs(600),
    );
    assert!(!park.is_parked());
    let off = ConfigPatch {
        wake_listen: Some(false),
        ..Default::default()
    };
    config.apply(&off);
    park.on_config(&off, &counters, &out, t0 + Duration::from_secs(600));
    park.tick(
        &Quiet {
            config: &config,
            no_active_plays: true,
            ring: &ring,
        },
        &counters,
        &out,
        t0 + Duration::from_secs(603),
    );
    assert!(
        park.is_parked(),
        "parking resumes once nothing is listened for"
    );
}
