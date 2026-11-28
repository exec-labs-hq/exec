//! Contracts 13.9 (background job authority): the daemon keeps a bounded, expiring copy of a
//! settled `canvas_generate_image` call so its job can still be rechecked after the tool returned.

use exec_mcp_protocol::tool::{ErrorCode, ToolError};

use super::hint_support::{call, Fixture};

const NATIVE: &str = "conn-1";

#[test]
fn a_settled_image_call_stays_trusted_for_its_job_while_the_session_lives() {
    let fixture = Fixture::new();
    let session = fixture.session(None);
    let id = session.lock().unwrap().id.clone();
    assert!(fixture
        .provider
        .call(call("gen-1", &id, "canvas_generate_image"))
        .is_ok());
    let record = fixture
        .tools
        .trusted_call(NATIVE, "gen-1")
        .expect("the job could not be rechecked after its tool call returned");
    assert_eq!(record.tool, "canvas_generate_image");
    assert!(fixture
        .tools
        .trusted_call("another-connection", "gen-1")
        .is_none());
    assert!(fixture.tools.trusted_call(NATIVE, "unknown").is_none());
    session.lock().unwrap().end();
    assert!(
        fixture.tools.trusted_call(NATIVE, "gen-1").is_none(),
        "an ended session must stop authorizing its job"
    );
}

#[test]
fn only_background_tools_are_kept_after_they_settle() {
    let fixture = Fixture::new();
    let session = fixture.session(None);
    let id = session.lock().unwrap().id.clone();
    assert!(fixture
        .provider
        .call(call("read-1", &id, "canvas_list"))
        .is_ok());
    assert!(fixture.tools.trusted_call(NATIVE, "read-1").is_none());
    assert!(fixture
        .provider
        .call(call("tx-1", &id, "video_media_transcribe"))
        .is_ok());
    assert!(fixture.tools.trusted_call(NATIVE, "tx-1").is_some());
    assert!(fixture
        .provider
        .call(call("gen-video-1", &id, "video_generate"))
        .is_ok());
    assert!(fixture.tools.trusted_call(NATIVE, "gen-video-1").is_some());
}

#[test]
fn a_failed_call_keeps_nothing_because_no_job_started() {
    let fixture = Fixture::new();
    let session = fixture.session(None);
    let id = session.lock().unwrap().id.clone();
    *fixture.channel.before_settle.lock().unwrap() = Some(Box::new(|tools, call_id| {
        tools.settle(
            NATIVE,
            call_id,
            Err(ToolError::new(ErrorCode::NotAllowed, "refused")),
        );
    }));
    assert!(fixture
        .provider
        .call(call("gen-2", &id, "canvas_generate_image"))
        .is_err());
    assert!(fixture.tools.trusted_call(NATIVE, "gen-2").is_none());
}

#[test]
fn closing_the_app_connection_drops_every_kept_call() {
    let fixture = Fixture::new();
    let session = fixture.session(None);
    let id = session.lock().unwrap().id.clone();
    assert!(fixture
        .provider
        .call(call("gen-3", &id, "canvas_generate_image"))
        .is_ok());
    assert!(fixture.tools.trusted_call(NATIVE, "gen-3").is_some());
    fixture.tools.detach(NATIVE);
    assert!(fixture.tools.trusted_call(NATIVE, "gen-3").is_none());
}

#[test]
fn kept_calls_expire_and_are_bounded_oldest_first() {
    let fixture = Fixture::new();
    let session = fixture.session(None);
    let id = session.lock().unwrap().id.clone();
    for index in 0..(super::MAX_BACKGROUND_CALLS + 5) {
        let call_id = format!("gen-{index}");
        assert!(fixture
            .provider
            .call(call(&call_id, &id, "canvas_generate_image"))
            .is_ok());
    }
    let now = std::time::Instant::now();
    assert!(fixture
        .tools
        .trusted_call_at(NATIVE, "gen-0", now)
        .is_none());
    assert!(fixture
        .tools
        .trusted_call_at(NATIVE, "gen-4", now)
        .is_none());
    let last = format!("gen-{}", super::MAX_BACKGROUND_CALLS + 4);
    assert!(fixture.tools.trusted_call_at(NATIVE, &last, now).is_some());
    let past_the_window = now + super::BACKGROUND_CALL_WINDOW + std::time::Duration::from_secs(1);
    assert!(
        fixture
            .tools
            .trusted_call_at(NATIVE, &last, past_the_window)
            .is_none(),
        "a kept call outlived the job window"
    );
}
