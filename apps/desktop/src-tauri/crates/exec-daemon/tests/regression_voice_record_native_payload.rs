//! The daemon's strict call-record schema is the contract the native recorder must send.
//! `auth_generation` is native admission metadata, so it must never reach this parser.
use exec_daemon::boot::boot;
use exec_daemon::dispatch::{dispatch_unary, RequestContext};
use exec_domain::VerifiedPrincipal;
use serde_json::json;

#[test]
fn the_call_record_parser_refuses_native_admission_metadata() {
    let root = tempfile::tempdir().unwrap();
    let daemon = boot(root.path()).unwrap();
    let context = RequestContext {
        principal: VerifiedPrincipal {
            user_id: "u".into(),
            organization_id: None,
            organization_role: None,
        },
        subscriber_id: "t".into(),
        control: None,
    };
    let start = json!({"kind":"session_started","id":"s","provider":"openai","model":"m",
        "voice":"v","surface":"console","started_at":1});
    let mut stamped = start.clone();
    stamped["auth_generation"] = 7.into();
    let error = dispatch_unary(&daemon.services, &context, "voice_realtime_record", stamped)
        .expect_err("the strict parser refuses auth_generation");
    assert_eq!(error.code, "invalid_request");
    let error = dispatch_unary(&daemon.services, &context, "voice_realtime_record", start);
    assert!(
        !matches!(&error, Err(e) if e.code == "invalid_request"),
        "the schema itself accepts the unstamped record: {error:?}"
    );
}
