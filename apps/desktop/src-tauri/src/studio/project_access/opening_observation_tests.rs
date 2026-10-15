use super::*;
use std::time::Duration;

#[test]
fn seven_consecutive_intervals_are_exact_and_only_complete_success_returns_data() {
    let started = Instant::now();
    let mut observation = OpeningObservation::observed(started);
    let mut elapsed = 0;
    for milliseconds in 1..7 {
        elapsed += milliseconds;
        observation.mark_at(started + Duration::from_millis(elapsed));
    }
    let record = observation
        .complete_at(started + Duration::from_millis(elapsed + 7))
        .expect("the completed opening must expose its seven exact intervals");
    assert_eq!(
        record,
        serde_json::json!({
            "admissionAuthorityMs":1.0,"localFilesMs":2.0,"fontInstallMs":3.0,
            "admitReauthorizeMs":4.0,"hostCallMs":5.0,"replyFinalizeMs":6.0,
            "finalAuthorityMs":7.0
        })
    );
}

#[test]
fn partial_backward_and_excess_boundary_observations_never_complete() {
    let started = Instant::now();
    let mut partial = OpeningObservation::observed(started);
    partial.mark_at(started + Duration::from_millis(1));
    assert!(partial
        .complete_at(started + Duration::from_millis(2))
        .is_none());
    let mut backward = OpeningObservation::observed(started);
    backward.mark_at(started + Duration::from_millis(5));
    backward.mark_at(started + Duration::from_millis(4));
    for _ in 0..5 {
        backward.mark_at(started + Duration::from_millis(6));
    }
    assert!(backward
        .complete_at(started + Duration::from_millis(7))
        .is_none());
    let mut excess = OpeningObservation::observed(started);
    for _ in 0..8 {
        excess.mark_at(started);
    }
    assert!(excess.complete_at(started).is_none());
}

#[test]
fn inert_create_and_mcp_observers_never_start_nested_clocks_or_complete() {
    let mut observation = OpeningObservation::inert();
    let fonts = observation.fonts();
    assert!(fonts.timer().elapsed().is_none());
    observation.set_fonts(fonts);
    for _ in 0..6 {
        observation.mark();
    }
    assert!(observation.complete_at(Instant::now()).is_none());
}

#[test]
fn reused_font_installation_keeps_zero_skipped_work_and_exact_fixed_keys() {
    let started = Instant::now();
    let mut observation = OpeningObservation::observed(started);
    let mut fonts = observation.fonts();
    fonts.reused();
    observation.set_fonts(fonts);
    for _ in 0..6 {
        observation.mark_at(started);
    }
    let record = observation.complete_at(started).unwrap();
    assert_eq!(
        record["fonts"],
        serde_json::json!({
            "installedReuse":true,"hostEnsureMs":0.0,"fontGetMs":0.0,"manifestInstallMs":0.0
        })
    );
    assert_eq!(record.as_object().unwrap().len(), 8);
}

#[test]
fn malformed_nested_durations_never_become_a_completed_font_record() {
    for invalid in [f64::NAN, f64::INFINITY, -1.0] {
        let mut fonts = FontObservation::observed();
        fonts.host_finished(Some(1.0));
        fonts.font_finished(Some(invalid));
        fonts.manifest_finished(Some(2.0));
        assert!(fonts.values().is_none());
    }
}

#[cfg(not(feature = "isolated-release-qa"))]
#[test]
fn ordinary_native_begin_is_inert_even_when_the_test_runtime_can_observe() {
    let mut observation = OpeningObservation::begin();
    assert!(observation.fonts().timer().elapsed().is_none());
    for _ in 0..6 {
        observation.mark();
    }
    assert!(observation.complete_at(Instant::now()).is_none());
}

#[tokio::test]
async fn actual_non_test_native_helpers_compile_without_clocks_or_diagnostic_labels() {
    use std::path::PathBuf;
    use std::process::Stdio;
    let source = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("src/studio/project_access");
    let directory =
        std::env::temp_dir().join(format!("exec-opening-exclusion-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir(&directory).unwrap();
    let wrapper = directory.join("ordinary.rs");
    std::fs::write(
        &wrapper,
        format!(
            r#"
mod studio {{ #[path={authority:?}] pub(crate) mod authority_observation; }}
#[path={font:?}] mod font_observation;
pub(crate) use font_observation::FontObservation;
#[path={opening:?}] mod opening_observation;
pub fn exercise() {{
 let mut observation=opening_observation::OpeningObservation::begin();
 let authority=observation.authority(); observation.admission_finished();
 let mut pass=authority.pass(studio::authority_observation::AuthorityPass::Initial);
 pass.native_session_finished(); pass.daemon_finished(); pass.native_path_finished();
 let mut fonts=observation.fonts();
 let timer=fonts.timer(); fonts.host_finished(timer.elapsed()); fonts.reused();
 observation.set_fonts(fonts); observation.mark(); observation.emit();
}}
"#,
            font = source.join("font_observation.rs"),
            opening = source.join("opening_observation.rs"),
            authority = source.parent().unwrap().join("authority_observation.rs")
        ),
    )
    .unwrap();
    let ir = directory.join("ordinary.ll");
    let errors = std::fs::File::create(directory.join("compiler.log")).unwrap();
    let mut compiler = tokio::process::Command::new("rustc")
        .args(["--edition=2021", "--crate-type=lib", "--emit=llvm-ir"])
        .arg(&wrapper)
        .arg("-o")
        .arg(&ir)
        .stdout(Stdio::null())
        .stderr(Stdio::from(errors))
        .spawn()
        .unwrap();
    let status = match tokio::time::timeout(Duration::from_secs(10), compiler.wait()).await {
        Ok(status) => status,
        Err(_) => {
            let _ = compiler.kill().await;
            compiler.wait().await
        }
    };
    let compiled = std::fs::read_to_string(&ir);
    let diagnostics = std::fs::read_to_string(directory.join("compiler.log")).unwrap();
    std::fs::remove_dir_all(&directory).unwrap();
    assert!(
        status.unwrap().success(),
        "ordinary helper compiler: {diagnostics}"
    );
    let compiled = compiled.unwrap();
    for absent in [
        "Instant",
        "EXEC_CANVAS_NATIVE_OPEN",
        "admissionAuthorityMs",
        "localFilesMs",
        "fontInstallMs",
        "admitReauthorizeMs",
        "hostCallMs",
        "replyFinalizeMs",
        "finalAuthorityMs",
        "hostEnsureMs",
        "fontGetMs",
        "manifestInstallMs",
        "admissionMs",
        "nativeSessionMs",
        "daemonRoundTripMs",
        "nativePathMs",
        "alloc..sync..Arc",
        "std..sync..poison..mutex..Mutex",
    ] {
        assert!(
            !compiled.contains(absent),
            "ordinary native helper retained {absent}"
        );
    }
}

#[test]
fn complete_authority_joins_the_original_seven_intervals_without_replacing_them() {
    use crate::studio::authority_observation::AuthorityPass;
    let started = Instant::now();
    let mut observation = OpeningObservation::observed(started);
    let authority = observation.authority();
    authority.admission_finished(0.0);
    for pass in [
        AuthorityPass::Initial,
        AuthorityPass::BeforeEffect,
        AuthorityPass::Final,
    ] {
        let mut clock = authority.pass(pass);
        clock.native_session_finished();
        clock.daemon_finished();
        clock.native_path_finished();
    }
    for milliseconds in 1..7 {
        observation.mark_at(started + Duration::from_millis(milliseconds));
    }
    let record = observation
        .complete_at(started + Duration::from_millis(7))
        .unwrap();
    assert_eq!(record["admissionAuthorityMs"], 1.0);
    assert_eq!(record["finalAuthorityMs"], 1.0);
    assert_eq!(record.as_object().unwrap().len(), 8);
    assert_eq!(record["authority"], authority.values().unwrap());
    assert_eq!(record["authority"]["passes"].as_array().unwrap().len(), 3);
}

#[test]
fn requested_incomplete_authority_suppresses_an_otherwise_complete_opening_record() {
    let started = Instant::now();
    let mut observation = OpeningObservation::observed(started);
    let authority = observation.authority();
    authority.admission_finished(0.0);
    for _ in 0..6 {
        observation.mark_at(started);
    }
    assert!(observation.complete_at(started).is_none());
}
