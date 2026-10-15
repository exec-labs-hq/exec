use exec_mcp_hub::{CanvasScope, Principal};
use exec_mcp_protocol::tool::{ErrorCode, ToolOutcome};

use super::hint_support::{call, Fixture};

fn denied(outcome: ToolOutcome) {
    assert_eq!(outcome.unwrap_err().code, ErrorCode::NotAllowed);
}

#[test]
fn sixty_four_admitted_sessions_preserve_context_and_unknown_session_does_not() {
    let fixture = Fixture::new();
    let sessions: Vec<_> = (0..64)
        .map(|index| fixture.session(Some(&format!("/work/{index}"))))
        .collect();
    denied(
        fixture
            .provider
            .call(call("overflow", "unknown", "canvas_list")),
    );
    assert!(fixture.channel.contexts().is_empty());
    for (index, session) in sessions.iter().enumerate() {
        let id = session.lock().unwrap().id.clone();
        assert!(fixture
            .provider
            .call(call(&format!("call-{index}"), &id, "canvas_list"))
            .is_ok());
    }
    for (index, context) in fixture.channel.contexts().into_iter().enumerate() {
        assert_eq!(
            context.unwrap().workspace_path,
            Some(format!("/work/{index}"))
        );
    }
}

#[test]
fn provider_callbacks_cannot_admit_unknown_sessions_or_revoke_real_admissions() {
    let fixture = Fixture::new();
    let real = fixture.session(Some("/work/sibling"));
    let id = real.lock().unwrap().id.clone();
    for invalid in [" ".to_owned(), "x".repeat(4097)] {
        fixture
            .provider
            .session_started("unknown", None, Some(&invalid), None);
        fixture
            .provider
            .session_started(&id, None, Some(&invalid), None);
        denied(fixture.provider.call(call("bad", "unknown", "canvas_list")));
    }
    assert!(fixture
        .provider
        .call(call("sibling", &id, "canvas_list"))
        .is_ok());
    assert_eq!(
        fixture.channel.contexts()[0]
            .as_ref()
            .unwrap()
            .workspace_path,
        Some("/work/sibling".into())
    );
}

#[test]
fn an_admitted_hintless_local_session_can_list_canvases_with_native_identity() {
    let fixture = Fixture::new();
    let session = fixture.session(None);
    let id = session.lock().unwrap().id.clone();
    assert!(fixture
        .provider
        .call(call("list", &id, "canvas_list"))
        .is_ok());
    let contexts = fixture.channel.contexts();
    let context = contexts[0].as_ref().unwrap();
    assert_eq!(context.call_id, "list");
    assert_eq!(context.workspace_path, None);
    assert_eq!(context.account.user_id, "user-1");
    assert_eq!(context.account.epoch, 7);
}

#[test]
fn an_unknown_legacy_browser_session_keeps_compatibility_without_context() {
    let fixture = Fixture::with_account(None);
    assert!(fixture
        .provider
        .call(call("browser", "unknown", "browser_read"))
        .is_ok());
    assert_eq!(fixture.channel.contexts(), vec![None]);
    denied(
        fixture
            .provider
            .call(call("canvas", "unknown", "canvas_list")),
    );
    assert_eq!(fixture.channel.contexts(), vec![None]);
}

#[test]
fn an_admitted_canvas_call_requires_the_current_signed_in_account() {
    let fixture = Fixture::with_account(None);
    let session = fixture.session(None);
    let id = session.lock().unwrap().id.clone();
    denied(fixture.provider.call(call("canvas", &id, "canvas_list")));
    assert!(fixture.channel.contexts().is_empty());
}

#[test]
fn an_unknown_canvas_principal_cannot_reach_a_legacy_non_canvas_tool() {
    let fixture = Fixture::new();
    let mut request = call("browser", "unknown", "browser_read");
    request.principal = Principal::Canvas(CanvasScope {
        user_id: "user-1".into(),
        account_epoch: 7,
        thread_id: "thread-1".into(),
        project_id: "project-1".into(),
        run_id: "run-1".into(),
        harness_session_id: "harness-1".into(),
        capability_id: "capability-1".into(),
    });
    denied(fixture.provider.call(request));
    assert!(fixture.channel.contexts().is_empty());
}

#[test]
fn session_end_during_account_lookup_prevents_dispatch() {
    let fixture = Fixture::new();
    let session = fixture.session(Some("/work/original"));
    let id = session.lock().unwrap().id.clone();
    *fixture.accounts.before_read.lock().unwrap() = Some(Box::new(move || {
        session.lock().unwrap().end();
    }));
    denied(fixture.provider.call(call("canvas", &id, "canvas_list")));
    assert!(fixture.channel.contexts().is_empty());
}

#[test]
fn a_fabricated_changed_hint_during_account_lookup_cannot_replace_authority() {
    let fixture = Fixture::new();
    let session = fixture.session(Some("/work/original"));
    let id = session.lock().unwrap().id.clone();
    let callback_id = id.clone();
    let provider = fixture.provider.clone();
    *fixture.accounts.before_read.lock().unwrap() = Some(Box::new(move || {
        provider.session_started(&callback_id, None, Some("/work/new"), None);
    }));
    assert!(fixture
        .provider
        .call(call("canvas", &id, "canvas_list"))
        .is_ok());
    assert_eq!(
        fixture.channel.contexts()[0]
            .as_ref()
            .unwrap()
            .workspace_path,
        Some("/work/original".into())
    );
}

#[test]
fn trusted_lookup_is_bound_to_connection_call_and_live_session_admission() {
    let fixture = Fixture::new();
    let session = fixture.session(None);
    let id = session.lock().unwrap().id.clone();
    let expected_id = id.clone();
    *fixture.channel.before_settle.lock().unwrap() = Some(Box::new(move |tools, call_id| {
        let record = tools.trusted_call("conn-1", call_id).unwrap();
        assert_eq!(record.tool, "canvas_list");
        assert_eq!(record.session, expected_id);
        assert!(record.session_revision.is_some());
        assert!(record.arguments.as_object().unwrap().is_empty());
        assert!(tools.trusted_call("old-connection", call_id).is_none());
        assert!(tools.trusted_call("conn-1", "unknown-call").is_none());
        session.lock().unwrap().end();
        assert!(tools.trusted_call("conn-1", call_id).is_none());
    }));
    assert!(fixture
        .provider
        .call(call("canvas", &id, "canvas_list"))
        .is_ok());
    assert!(fixture.tools.trusted_call("conn-1", "canvas").is_none());
}

#[test]
fn callback_replay_cannot_revive_an_ended_pending_calls_authority() {
    let fixture = Fixture::new();
    let session = fixture.session(Some("/work/original"));
    let id = session.lock().unwrap().id.clone();
    let callback_id = id.clone();
    let provider = fixture.provider.clone();
    *fixture.channel.before_settle.lock().unwrap() = Some(Box::new(move |tools, call_id| {
        assert!(tools.trusted_call("conn-1", call_id).is_some());
        session.lock().unwrap().end();
        provider.session_started(&callback_id, None, Some("/work/original"), None);
        assert!(tools.trusted_call("conn-1", call_id).is_none());
    }));
    assert!(fixture
        .provider
        .call(call("canvas", &id, "canvas_list"))
        .is_ok());
}

#[test]
fn a_session_started_before_attachment_uses_the_registrys_admitted_record() {
    let fixture = Fixture::new();
    fixture.tools.detach("conn-1");
    let session = fixture.session(None);
    let id = session.lock().unwrap().id.clone();
    let provider = fixture.reconnect("conn-2");
    assert!(provider.call(call("canvas", &id, "canvas_list")).is_ok());
    assert!(fixture.channel.contexts()[0].is_some());
}

#[test]
fn provider_replacement_preserves_live_admission_and_closes_the_old_instance() {
    let fixture = Fixture::new();
    let session = fixture.session(Some("/work/current"));
    let id = session.lock().unwrap().id.clone();
    let provider = fixture.reconnect("conn-2");
    assert!(provider.call(call("canvas", &id, "canvas_list")).is_ok());
    assert_eq!(
        fixture
            .provider
            .call(call("old", &id, "canvas_list"))
            .unwrap_err()
            .code,
        ErrorCode::ProviderUnavailable
    );
}
