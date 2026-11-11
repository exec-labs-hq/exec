use super::*;

#[test]
fn every_voice_operation_is_served_here_and_nothing_else_is() {
    for name in [
        "voice_project_agent_get",
        "voice_project_agent_set",
        "voice_project_agent_clear",
        "voice_realtime_record",
    ] {
        assert!(supports(name), "{name}");
    }
    assert!(
        !supports("voice_settings_get"),
        "settings stay native to the shell"
    );
}

#[test]
fn a_call_record_decodes_for_each_kind_and_refuses_unknown_fields() {
    let started = serde_json::json!({
        "kind": "session_started", "id": "s", "provider": "openai", "model": "gpt-live-1",
        "voice": "marin", "surface": "console", "started_at": 1
    });
    assert!(matches!(
        decode::<Record>(started).unwrap(),
        Record::SessionStarted {
            conversation_id: None,
            predecessor_id: None,
            ..
        }
    ));
    let chat = serde_json::json!({
        "kind": "session_started", "id": "s", "conversation_id": "c", "provider": "openai",
        "model": "m", "voice": "v", "surface": "console", "started_at": 1
    });
    assert!(matches!(
        decode::<Record>(chat).unwrap(),
        Record::SessionStarted {
            conversation_id: Some(_),
            ..
        }
    ));
    let ended =
        serde_json::json!({"kind": "session_ended", "id": "s", "reason": "idle", "ended_at": 2});
    assert!(matches!(
        decode::<Record>(ended).unwrap(),
        Record::SessionEnded { .. }
    ));
    let usage = serde_json::json!({
        "kind": "usage", "request_id": "r", "realtime_session_id": "s", "provider": "openai",
        "model": "m", "input_tokens": 0, "output_tokens": 0, "cached_read_tokens": 0,
        "audio_input_tokens": 0, "audio_output_tokens": 0, "total_tokens": 0, "created_at": 3
    });
    assert!(matches!(
        decode::<Record>(usage.clone()).unwrap(),
        Record::Usage {
            audio_input_ms: 0,
            ..
        }
    ));

    let mut sneaky = usage;
    sneaky["user_id"] = "someone-else".into();
    assert!(
        decode::<Record>(sneaky).is_err(),
        "a payload can never name the person"
    );
    assert!(decode::<Record>(serde_json::json!({"kind": "mystery"})).is_err());
}

#[test]
fn the_person_cannot_be_chosen_through_the_project_agent_arguments() {
    let sneaky = serde_json::json!({"repository_id": "r", "user_id": "someone-else"});
    assert!(decode::<ProjectArgs>(sneaky).is_err());
    let set = serde_json::json!({"repository_id": "r", "harness_id": "codex"});
    assert!(decode::<SetArgs>(set).unwrap().model_id.is_none());
}

#[test]
fn the_two_messages_a_person_can_act_on_are_theirs_and_database_trouble_is_not() {
    assert_eq!(
        store_error("Project is unavailable.".into()).code,
        "invalid_request"
    );
    assert_eq!(
        store_error("That agent choice is not valid.".into()).code,
        "invalid_request"
    );
    assert_eq!(store_error("disk I/O error".into()).code, "unavailable");
}

fn actor(user: &str) -> RequestContext {
    RequestContext {
        principal: exec_domain::VerifiedPrincipal {
            user_id: user.into(),
            organization_id: None,
            organization_role: None,
        },
        subscriber_id: "voice-account-test".into(),
        control: None,
    }
}

#[test]
fn a_call_record_cannot_attach_end_or_bill_another_accounts_session() {
    let root = tempfile::tempdir().unwrap();
    let daemon = crate::boot::boot_test_fixture(root.path()).unwrap();
    daemon.services.store.lock_connection().unwrap().execute_batch(
        "INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('user-a','a@example.test',1,1),('user-b','b@example.test',1,1);\
         INSERT INTO repositories(id,user_id,name,origin,created_at,updated_at,path,base_branch) VALUES('r','user-a','r','local',1,1,'/tmp/voice-accounts','main');\
         INSERT INTO threads(id,repository_id,user_id,title,last_active,created_at,updated_at,branch,worktree_path) VALUES('t','r','user-a','t',1,1,1,'t','/tmp/voice-accounts/t');\
         INSERT INTO conversations(id,thread_id,user_id,title,harness_id,title_source,state,created_at,updated_at) VALUES('c','t','user-a','c','codex','generated','ready',1,1);"
    ).unwrap();
    let start = serde_json::json!({"kind":"session_started","id":"s","conversation_id":"c","provider":"openai","model":"m","voice":"v","surface":"console","started_at":1});
    assert!(
        dispatch(
            &daemon.services,
            &actor("user-b"),
            "voice_realtime_record",
            start.clone()
        )
        .is_err(),
        "foreign conversation must be refused"
    );
    dispatch(
        &daemon.services,
        &actor("user-a"),
        "voice_realtime_record",
        start,
    )
    .unwrap();
    let end = serde_json::json!({"kind":"session_ended","id":"s","reason":"stopped","ended_at":2});
    assert!(
        dispatch(
            &daemon.services,
            &actor("user-b"),
            "voice_realtime_record",
            end
        )
        .is_err(),
        "foreign session cannot be ended"
    );
    let usage = serde_json::json!({"kind":"usage","request_id":"bill","realtime_session_id":"s","provider":"openai","model":"m","input_tokens":0,"output_tokens":0,"cached_read_tokens":0,"audio_input_tokens":0,"audio_output_tokens":0,"total_tokens":0,"audio_input_ms":1000,"created_at":2});
    assert!(
        dispatch(
            &daemon.services,
            &actor("user-b"),
            "voice_realtime_record",
            usage
        )
        .is_err(),
        "foreign session cannot be billed"
    );
}
