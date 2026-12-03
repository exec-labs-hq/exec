#![allow(clippy::unwrap_used, clippy::expect_used)]

use super::*;
use std::time::Duration;

#[test]
fn plaintext_is_only_permitted_for_loopback_development() {
    assert!(CloudApiClient::new("http://127.0.0.1:8080").is_ok());
    assert!(CloudApiClient::new("http://localhost:8080").is_ok());
    assert!(CloudApiClient::new("https://api.exec.test").is_ok());
    assert_eq!(
        CloudApiClient::new("http://api.exec.test").unwrap_err(),
        "cloud_api_base_url_insecure"
    );
    assert_eq!(
        CloudApiClient::new("ftp://api.exec.test").unwrap_err(),
        "cloud_api_base_url_insecure"
    );
}

#[test]
fn credentials_embedded_in_the_base_url_are_rejected() {
    assert_eq!(
        CloudApiClient::new("https://user:secret@api.exec.test").unwrap_err(),
        "cloud_api_base_url_invalid"
    );
    assert_eq!(
        CloudApiClient::new("not a url").unwrap_err(),
        "cloud_api_base_url_invalid"
    );
}

#[test]
fn path_segments_cannot_escape_the_configured_host() {
    let client = CloudApiClient::new("https://api.exec.test").unwrap();
    let url = client
        .url(&["v1", "orchestration", "../../evil", "skills"], &[])
        .unwrap();
    assert_eq!(url.host_str(), Some("api.exec.test"));
    assert!(url
        .as_str()
        .starts_with("https://api.exec.test/v1/orchestration/"));
    assert!(!url.as_str().contains("//evil"));
}

#[test]
fn query_values_are_percent_encoded_and_empty_values_are_omitted() {
    let client = CloudApiClient::new("https://api.exec.test").unwrap();
    let url = client
        .url(
            &["v1", "orchestration"],
            &[("cursor", "a b&c=d".to_string()), ("status", String::new())],
        )
        .unwrap();
    assert_eq!(url.query(), Some("cursor=a+b%26c%3Dd"));
}

#[test]
fn deadline_ordering_never_inverts() {
    // The Go route bound is 15 s and the React IPC bound is 45 s. This host
    // bound must sit strictly between them, or a healthy slow request would
    // be reported as a host failure.
    assert!(REQUEST_TIMEOUT > Duration::from_secs(15));
    assert!(REQUEST_TIMEOUT < Duration::from_secs(45));
    assert!(CONNECT_TIMEOUT < REQUEST_TIMEOUT);
}

#[test]
fn server_envelopes_are_carried_through_and_unknown_bodies_are_not() {
    let error = server_error(
            reqwest::StatusCode::CONFLICT,
            br#"{"error":{"code":"conflict","message":"That name is already in use.","request_id":"r1","retryable":false}}"#,
        );
    assert_eq!(error.code, "conflict");
    assert_eq!(error.request_id.as_deref(), Some("r1"));
    assert!(!error.retryable);

    let opaque = server_error(
        reqwest::StatusCode::BAD_REQUEST,
        b"<html>stack trace</html>",
    );
    assert_eq!(opaque.code, "cloud_request_failed");
    assert!(!opaque.message.contains("stack"));

    let unavailable = server_error(reqwest::StatusCode::BAD_GATEWAY, b"");
    assert_eq!(unavailable.code, "cloud_unavailable");
    assert!(unavailable.retryable);
}

#[tokio::test]
async fn every_request_carries_a_fresh_w3c_traceparent() {
    let _isolated = super::metrics_isolation::shared();
    use super::test_server::{response, Reply, Server};

    let server = Server::start(|_, _| Reply::Raw(response("200 OK", "", b"{}")));
    let client = CloudApiClient::new(&server.base).unwrap();
    for _ in 0..2 {
        send_authorized(&client, "token", Request::get(&["v1", "usage"]))
            .await
            .unwrap();
    }

    let seen = server.seen.lock().unwrap();
    let trace_ids: Vec<String> = seen
        .iter()
        .map(|request| {
            let (_, value) = request
                .headers
                .iter()
                .find(|(name, _)| name.eq_ignore_ascii_case("traceparent"))
                .expect("traceparent header was sent");
            let parts: Vec<&str> = value.split('-').collect();
            assert_eq!((parts[0], parts[1].len(), parts[2].len()), ("00", 32, 16));
            parts[1].to_owned()
        })
        .collect();
    assert_eq!(trace_ids.len(), 2);
    assert_ne!(trace_ids[0], trace_ids[1]);
}

#[test]
fn oss_endpoint_validates_loopback_urls_and_file_security() {
    use super::oss_endpoint::{read_validated_endpoint, validate_loopback_endpoint_url};

    assert!(validate_loopback_endpoint_url("http://127.0.0.1:54321").is_some());
    assert!(validate_loopback_endpoint_url("http://127.0.0.1:54321/").is_some());
    for bad in [
        "http://127.0.0.1",
        "http://127.0.0.1:0",
        "http://127.0.0.1:65536",
        "http://localhost:54321",
        "https://127.0.0.1:54321",
        "http://u:p@127.0.0.1:54321",
        "http://127.0.0.1:54321/v1",
        "http://127.0.0.1:54321?q=1",
        "http://127.0.0.1:54321#f",
    ] {
        assert!(
            validate_loopback_endpoint_url(bad).is_none(),
            "accepted {bad}"
        );
    }

    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("oss-api.endpoint.json");
    {
        let mut opts = std::fs::OpenOptions::new();
        opts.write(true).create(true).truncate(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        use std::io::Write;
        opts.open(&path)
            .unwrap()
            .write_all(br#"{"url":"http://127.0.0.1:51234","pid":99,"epoch":3}"#)
            .unwrap();
    }
    let (rec, parsed) = read_validated_endpoint(&path).unwrap();
    assert_eq!((rec.pid, rec.epoch), (99, 3));
    assert_eq!(parsed.as_str(), "http://127.0.0.1:51234/");

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let link = dir.path().join("link.json");
        std::os::unix::fs::symlink(&path, &link).unwrap();
        assert!(read_validated_endpoint(&link).is_err());

        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o644)).unwrap();
        assert!(read_validated_endpoint(&path).is_err());
    }
}

#[test]
fn dynamic_client_rebinds_when_endpoint_file_rotates() {
    if std::env::var_os("EXEC_API_BASE_URL")
        .filter(|v| !v.is_empty())
        .is_some()
    {
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let client = CloudApiClient::from_environment_with_data_root(Some(dir.path())).unwrap();
    assert_eq!(
        client.url(&["v1", "ping"], &[]).unwrap().as_str(),
        "http://127.0.0.1:8080/v1/ping"
    );

    let path = dir.path().join("oss-api.endpoint.json");
    std::fs::write(oss_endpoint::managed_endpoint_marker(&path), "1").unwrap();
    let error = client.url(&["v1", "ping"], &[]).unwrap_err();
    assert_eq!(error.code, "cloud_unavailable");
    assert!(error.retryable);
    let write_ep = |port: u16, epoch: u64| {
        let tmp = dir.path().join(format!(".ep-{epoch}.tmp"));
        let mut opts = std::fs::OpenOptions::new();
        opts.write(true).create(true).truncate(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        use std::io::Write;
        opts.open(&tmp)
            .unwrap()
            .write_all(
                format!(r#"{{"url":"http://127.0.0.1:{port}","pid":42,"epoch":{epoch}}}"#)
                    .as_bytes(),
            )
            .unwrap();
        std::fs::rename(&tmp, &path).unwrap();
    };

    write_ep(52101, 1);
    assert_eq!(
        client.url(&["v1", "ping"], &[]).unwrap().as_str(),
        "http://127.0.0.1:52101/v1/ping"
    );
    write_ep(52202, 2);
    assert_eq!(
        client.url(&["v1", "ping"], &[]).unwrap().as_str(),
        "http://127.0.0.1:52202/v1/ping"
    );
    std::fs::remove_file(path).unwrap();
    assert!(client.url(&["v1", "ping"], &[]).is_err());
}

#[tokio::test]
async fn dynamic_loopback_client_never_follows_redirects() {
    let _isolated = super::metrics_isolation::shared();
    use super::test_server::{response, Reply, Server};

    if std::env::var_os("EXEC_API_BASE_URL")
        .filter(|v| !v.is_empty())
        .is_some()
    {
        return;
    }
    let target = Server::start(|_, _| Reply::Raw(response("200 OK", "", b"{}")));
    let location = format!("Location: {}/stolen\r\n", target.base);
    let redirector = Server::start(move |_, _| Reply::Raw(response("302 Found", &location, b"")));

    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("oss-api.endpoint.json");
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    use std::io::Write;
    opts.open(&path)
        .unwrap()
        .write_all(format!(r#"{{"url":"{}","pid":42,"epoch":1}}"#, redirector.base).as_bytes())
        .unwrap();

    let client = CloudApiClient::from_environment_with_data_root(Some(dir.path())).unwrap();
    let result = send_authorized(&client, "oss-secret-token", Request::get(&["v1", "usage"])).await;
    assert_eq!(redirector.seen.lock().unwrap().len(), 1);
    assert!(result.is_err(), "redirect must not succeed as 200 OK");
    assert!(
        target.seen.lock().unwrap().is_empty(),
        "loopback OSS client must never follow redirects with bearer token"
    );
}
