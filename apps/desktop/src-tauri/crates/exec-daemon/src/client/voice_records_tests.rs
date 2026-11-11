use super::*;
use crate::client::connect;
use crate::supervise::Shutdown;
use serde_json::json;
use std::thread;
use std::time::{Duration, Instant};

fn actor(user: &str, org: &str) -> WirePrincipal {
    WirePrincipal {
        user_id: user.into(),
        organization_id: Some(org.into()),
        organization_role: None,
        user: None,
    }
}

#[test]
fn native_history_keeps_its_original_owner_across_a_real_channel_account_switch() {
    let root = tempfile::tempdir().unwrap();
    let daemon = crate::boot::boot_test_fixture(root.path()).unwrap();
    let socket = daemon.socket_path.clone();
    let token = daemon.token.value().to_owned();
    let services = daemon.services.clone();
    services.store.lock_connection().unwrap().execute_batch("INSERT INTO users(id,email,updated_at,last_seen_at) VALUES('a','a@example.test',1,1),('b','b@example.test',1,1)").unwrap();
    let shutdown = Shutdown::new();
    let server_shutdown = shutdown.clone();
    let server =
        thread::spawn(move || crate::transport::local::serve(daemon, server_shutdown).unwrap());
    let owner = actor("a", "original");
    let deadline = Instant::now() + Duration::from_secs(3);
    let client = loop {
        match connect(&socket, &token, owner.clone()) {
            Ok(client) => break client,
            Err(_) if Instant::now() < deadline => thread::sleep(Duration::from_millis(10)),
            Err(error) => panic!("connect: {error:?}"),
        }
    };
    client
        .update_session(1, Some(actor("b", "replacement")))
        .unwrap();
    client.record_voice(owner.clone(), json!({"kind":"session_started","id":"s","provider":"openai","model":"m","voice":"v","surface":"console","started_at":1})).unwrap();
    client
        .record_voice(
            owner.clone(),
            json!({"kind":"session_ended","id":"s","reason":"stopped","ended_at":2}),
        )
        .unwrap();
    client.record_voice(owner, json!({"kind":"usage","request_id":"bill","realtime_session_id":"s","provider":"openai","model":"m","input_tokens":0,"output_tokens":0,"cached_read_tokens":0,"audio_input_tokens":0,"audio_output_tokens":0,"total_tokens":0,"audio_input_ms":1000,"created_at":2})).unwrap();
    let result: (String, String) = services
        .store
        .lock_connection()
        .unwrap()
        .query_row(
            "SELECT user_id,organization_id FROM usage_events WHERE request_id='bill'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(result, ("a".into(), "original".into()));
    client.update_session(2, None).unwrap();
    client.record_voice(actor("a", "original"), json!({"kind":"usage","request_id":"late","realtime_session_id":"s","provider":"openai","model":"m","input_tokens":0,"output_tokens":0,"cached_read_tokens":0,"audio_input_tokens":0,"audio_output_tokens":0,"total_tokens":0,"created_at":3})).unwrap();
    client
        .update_session(3, Some(actor("b", "replacement")))
        .unwrap();
    assert!(client
        .call("usage_outbox_next", json!({"limit":100}), "b-outbox", 5000)
        .unwrap()
        .is_null());
    client
        .update_session(4, Some(actor("a", "some-other-org")))
        .unwrap();
    let batch = client
        .call("usage_outbox_next", json!({"limit":100}), "a-outbox", 5000)
        .unwrap();
    assert_eq!(batch["organization_id"], "original");
    assert_eq!(batch["events"][0]["requestId"], "bill");
    assert_eq!(batch["events"][1]["requestId"], "late");
    drop(client);
    shutdown.request();
    server.join().unwrap();
}
