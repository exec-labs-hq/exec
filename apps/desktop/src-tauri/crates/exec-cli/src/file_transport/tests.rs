use std::fs;
use std::thread;
use std::time::{Duration, Instant};

use super::envelope::{build_request, canonical_bytes};
use super::io::inbox_path;
use super::{execute, parse_reply};
use crate::commands::DelegateCommand;
use crate::delegation_crypto::hmac_sha256;
use crate::identity::DelegatedIdentity;
use base64::Engine;

fn temporary_worker_dir() -> std::path::PathBuf {
    let path = std::env::temp_dir().join(format!("execctl-file-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(path.join("outbox")).expect("create outbox");
    fs::create_dir_all(path.join("inbox")).expect("create inbox");
    path
}

fn identity(worker_dir: &std::path::Path) -> DelegatedIdentity {
    DelegatedIdentity::from_values(
        Some("/tmp/execd.sock".into()),
        Some("capability".into()),
        Some(worker_dir.to_string_lossy().into_owned()),
        Some("run-1".into()),
        Some("worker-1".into()),
        Some("2".into()),
    )
    .expect("file identity")
}

#[test]
fn file_transport_writes_a_signed_request_and_cleans_its_reply() {
    let worker_dir = temporary_worker_dir();
    let responder_dir = worker_dir.clone();
    let responder = thread::spawn(move || {
        let outbox = responder_dir.join("outbox");
        let deadline = Instant::now() + Duration::from_secs(2);
        let request_path = loop {
            let mut paths = fs::read_dir(&outbox)
                .expect("read outbox")
                .filter_map(Result::ok)
                .map(|entry| entry.path())
                .filter(|path| {
                    path.extension()
                        .is_some_and(|extension| extension == "json")
                });
            if let Some(path) = paths.next() {
                break path;
            }
            assert!(Instant::now() < deadline, "request was not published");
            thread::sleep(Duration::from_millis(10));
        };
        let request: serde_json::Value =
            serde_json::from_slice(&fs::read(&request_path).unwrap()).unwrap();
        assert_eq!(request["schema"], "exec.request/1");
        assert_eq!(request["run"], "run-1");
        assert_eq!(request["worker"], "worker-1");
        let id = request["id"].as_str().unwrap();
        let reply_path = inbox_path(&responder_dir, id);
        let temporary = reply_path.with_extension("json.tmp");
        fs::write(
            &temporary,
            serde_json::json!({
                "schema": "exec.reply/1",
                "id": id,
                "ok": true,
                "result": { "workerId": "child-1" },
            })
            .to_string(),
        )
        .unwrap();
        fs::rename(temporary, reply_path).unwrap();
    });

    let output = execute(
        &identity(&worker_dir),
        DelegateCommand::StopSelf,
        Duration::from_secs(2),
    )
    .expect("file execution succeeds");
    responder.join().expect("responder exits");
    assert_eq!(output, "{\n  \"workerId\": \"child-1\"\n}");
    assert!(fs::read_dir(worker_dir.join("inbox"))
        .unwrap()
        .next()
        .is_none());
    let status: serde_json::Value =
        serde_json::from_slice(&fs::read(worker_dir.join("status.json")).unwrap()).unwrap();
    assert_eq!(status["schema"], "exec.worker.status/1");
    assert_eq!(status["workerId"], "worker-1");
    assert_eq!(status["generation"], 2);
    assert_eq!(status["state"], "stopped");
    assert_eq!(status["headline"], "Stopping this worker");
    assert!(status["updatedAt"].as_str().is_some());
    assert!(fs::read_dir(&worker_dir).unwrap().all(|entry| !entry
        .unwrap()
        .file_name()
        .to_string_lossy()
        .contains(".tmp")));
    fs::remove_dir_all(worker_dir).unwrap();
}

#[test]
fn envelope_signature_covers_the_canonical_payload() {
    let worker_dir = temporary_worker_dir();
    let identity = identity(&worker_dir);
    let request = build_request(&identity, DelegateCommand::StopSelf).expect("build request");
    let supplied = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(&request.sig)
        .expect("decode signature");
    assert_eq!(
        supplied,
        hmac_sha256(
            identity.signing_key.as_ref().unwrap().as_ref(),
            &canonical_bytes(&request)
        ),
    );
    fs::remove_dir_all(worker_dir).unwrap();
}

#[test]
fn file_envelope_refuses_an_invalid_worker_identifier_before_writing() {
    let worker_dir = temporary_worker_dir();
    let invalid_identity = DelegatedIdentity::from_values(
        Some("/tmp/execd.sock".into()),
        Some("capability".into()),
        Some(worker_dir.to_string_lossy().into_owned()),
        Some("run-1".into()),
        Some("worker\\n1".into()),
        Some("2".into()),
    )
    .expect("identity syntax is checked when the envelope is built");
    assert!(matches!(
        build_request(&invalid_identity, DelegateCommand::StopSelf),
        Err(error) if error == "this worker has an invalid worker id"
    ));
    fs::remove_dir_all(worker_dir).unwrap();
}

#[test]
fn failed_file_reply_preserves_the_socket_error_format() {
    assert_eq!(
        parse_reply(
            "request-1",
            br#"{"schema":"exec.reply/1","id":"request-1","ok":false,"error":{"code":"invalid_role","message":"No such role."}}"#,
        ),
        Err("error[invalid_role]: No such role.".into()),
    );
}

#[test]
fn reply_with_an_inconsistent_success_shape_is_rejected() {
    assert_eq!(
        parse_reply(
            "request-1",
            br#"{"schema":"exec.reply/1","id":"request-1","ok":false,"result":null}"#,
        ),
        Err("the daemon reply does not match this request".into()),
    );
}

#[test]
fn reply_with_unknown_fields_is_rejected() {
    assert_eq!(
        parse_reply(
            "request-1",
            br#"{"schema":"exec.reply/1","id":"request-1","ok":true,"result":null,"extra":true}"#,
        ),
        Err("the daemon reply is malformed".into()),
    );
}
