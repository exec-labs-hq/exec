//! Request policy of the sandbox inference proxy: which methods and bodies reach the upstream.

use tokio::io::{duplex, AsyncReadExt, AsyncWriteExt};

use super::proxy::{ProxyConfig, UpstreamCredentialSource};
use super::proxy_http::handle_proxy_conn;

struct Creds;
impl UpstreamCredentialSource for Creds {
    fn provider_key(&self, _harness_id: &str) -> Option<String> {
        Some("sk-host-secret".into())
    }
    fn runner_lease_bearer(&self) -> Option<String> {
        None
    }
}

/// Status the proxy answers with. A request the policy lets through is refused
/// by the closed upstream port with 502, which no policy check produces.
async fn status_for(method: &str, body: &[u8], pinned: Option<&str>) -> u16 {
    let config = ProxyConfig {
        pinned_model: pinned.map(str::to_owned),
        anthropic_upstream: "http://127.0.0.1:1".into(),
        ..ProxyConfig::default()
    };
    let (mut client, server) = duplex(64 * 1024);
    let head = format!(
        "{method} /anthropic/v1/messages HTTP/1.1\r\nx-api-key: tok\r\ncontent-length: {}\r\n\r\n",
        body.len()
    );
    client.write_all(head.as_bytes()).await.unwrap();
    client.write_all(body).await.unwrap();
    handle_proxy_conn(server, &config, "tok", &Creds, &reqwest::Client::new())
        .await
        .unwrap();
    let mut response = String::new();
    client.read_to_string(&mut response).await.unwrap();
    response.split_whitespace().nth(1).unwrap().parse().unwrap()
}

#[tokio::test]
async fn a_pinned_run_refuses_a_body_it_cannot_check() {
    assert_eq!(status_for("POST", b"not json", Some("m1")).await, 400);
    assert_eq!(
        status_for("POST", br#"{"model": 7}"#, Some("m1")).await,
        403
    );
    assert_eq!(
        status_for("POST", br#"{"model":"m2"}"#, Some("m1")).await,
        403
    );
}

#[tokio::test]
async fn a_pinned_run_still_forwards_what_it_can_check() {
    assert_eq!(
        status_for("POST", br#"{"model":"m1"}"#, Some("m1")).await,
        502
    );
    assert_eq!(status_for("GET", b"", Some("m1")).await, 502);
    assert_eq!(status_for("POST", b"not json", None).await, 502);
}

#[tokio::test]
async fn only_get_and_post_reach_the_upstream() {
    assert_eq!(status_for("GET", b"", None).await, 502);
    for method in ["DELETE", "PUT", "PATCH", "BREW"] {
        assert_eq!(status_for(method, b"", None).await, 405, "{method}");
    }
}
