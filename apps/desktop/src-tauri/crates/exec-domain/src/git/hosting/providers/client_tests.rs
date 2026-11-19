use super::client::status_error;
use super::client::Client;
use serde_json::json;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpListener,
    time::{timeout, Duration},
};

#[tokio::test]
async fn client_refuses_scope_escapes_before_contacting_a_server() {
    let client = Client::for_test_server("https://fixture.invalid/api/repository/");
    for path in [
        "https://foreign.invalid/steal",
        "//foreign.invalid/steal",
        "../other",
        "%2e%2e/other",
        "/api/other",
    ] {
        assert_eq!(
            client.request("GET", path, None).await.unwrap_err().code,
            "invalid_input"
        );
    }
    assert!(client.request("CONNECT", "pulls", None).await.is_err());
}

#[test]
fn client_validation_failures_do_not_claim_a_connectivity_problem() {
    for status in [400, 405, 406] {
        let error = status_error(status);
        assert_eq!(error.code, "provider_action_blocked");
        assert!(!error.retryable);
    }
}

#[tokio::test]
async fn client_text_excerpts_keep_a_bounded_unicode_tail_and_allow_the_next_log() {
    let value = format!("{}final failure", "🎨".repeat(2_100_000));
    let client = Client::fixture(vec![json!(value), json!("next job failed")]);
    let (text, truncated) = client
        .request_text_excerpt("GET", "jobs/1/trace")
        .await
        .unwrap();
    assert!(truncated);
    assert!(text.len() <= 8 * 1024 * 1024);
    assert!(text.ends_with("final failure"));
    assert_eq!(
        client
            .request_text_excerpt("GET", "jobs/2/trace")
            .await
            .unwrap(),
        ("next job failed".into(), false)
    );
}

#[tokio::test]
async fn client_roundtrip_uses_real_http_and_never_retries_uncertain_writes() {
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .expect("loopback HTTP fixture needs network permission");
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(async move {
        let mut requests = vec![];
        for (status, body) in [
            (201, r#"{"created":true}"#),
            (401, r#"{"message":"fixture-secret"}"#),
            (502, r#"{"message":"private failure"}"#),
            (408, r#"{"message":"uncertain timeout"}"#),
        ] {
            let (mut stream, _) = timeout(Duration::from_secs(3), listener.accept())
                .await
                .unwrap()
                .unwrap();
            let mut bytes = vec![];
            loop {
                let mut buffer = [0; 4096];
                let count = timeout(Duration::from_secs(3), stream.read(&mut buffer))
                    .await
                    .unwrap()
                    .unwrap();
                assert_ne!(count, 0);
                bytes.extend_from_slice(&buffer[..count]);
                let wire = String::from_utf8_lossy(&bytes);
                if let Some((headers, body)) = wire.split_once("\r\n\r\n") {
                    let length = headers
                        .lines()
                        .find_map(|line| {
                            line.to_ascii_lowercase()
                                .strip_prefix("content-length:")
                                .map(|v| v.trim().parse::<usize>().unwrap())
                        })
                        .unwrap_or(0);
                    if body.len() >= length {
                        break;
                    }
                }
                assert!(bytes.len() < 16384);
            }
            requests.push(String::from_utf8(bytes).unwrap());
            let response=format!("HTTP/1.1 {status} Fixture\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",body.len());
            stream.write_all(response.as_bytes()).await.unwrap();
        }
        requests
    });
    let client = Client::for_test_server(&format!("http://{address}/api/repository/"));
    assert_eq!(
        client
            .request("POST", "pulls", Some(json!({"title":"café"})))
            .await
            .unwrap(),
        json!({"created":true})
    );
    let denied = client.request("GET", "", None).await.unwrap_err();
    assert_eq!(denied.code, "provider_auth_required");
    assert!(!denied.message.contains("fixture-secret"));
    let unknown = client
        .request("POST", "pulls", Some(json!({"title":"one attempt"})))
        .await
        .unwrap_err();
    assert_eq!(unknown.code, "provider_outcome_unknown");
    assert!(!unknown.retryable);
    let timeout = client
        .request(
            "POST",
            "pulls",
            Some(json!({"title":"one timeout attempt"})),
        )
        .await
        .unwrap_err();
    assert_eq!(timeout.code, "provider_outcome_unknown");
    assert!(!timeout.retryable);
    let requests = server.await.unwrap();
    assert_eq!(requests.len(), 4);
    assert!(requests[0].starts_with("POST /api/repository/pulls "));
    assert!(requests[0]
        .to_ascii_lowercase()
        .contains("authorization: bearer fixture-secret"));
    assert!(requests[0].contains("café"));
    assert!(requests[1].starts_with("GET /api/repository "));
}
