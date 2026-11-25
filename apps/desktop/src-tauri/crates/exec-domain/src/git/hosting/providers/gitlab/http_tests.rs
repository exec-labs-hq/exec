use super::super::super::types::PullRequestAction;
use super::super::client::Client;
use super::tests::{head, project, repository};
use serde_json::{json, Value};
use std::io::{Read, Write};
use std::net::TcpListener;
use std::time::{Duration, Instant};

#[tokio::test]
async fn creation_uses_real_http_with_a_published_sha_and_project_scoped_payload() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let base = format!(
        "http://{}/api/v4/projects/team%2Fsubgroup%2Fproject/",
        listener.local_addr().unwrap()
    );
    let server = std::thread::spawn(move || {
        let responses = [
            project(),
            json!({"commit":{"id":head()}}),
            json!({"iid":7,"title":"Draft: New request"}),
        ];
        let deadline = Instant::now() + Duration::from_secs(5);
        let mut requests = Vec::new();
        for response in responses {
            let mut stream = loop {
                match listener.accept() {
                    Ok((stream, _)) => break stream,
                    Err(error)
                        if error.kind() == std::io::ErrorKind::WouldBlock
                            && Instant::now() < deadline =>
                    {
                        std::thread::sleep(Duration::from_millis(5))
                    }
                    Err(error) => panic!("fixture HTTP request: {error}"),
                }
            };
            // macOS inherits the listener's nonblocking mode on accept.
            stream.set_nonblocking(false).unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(2)))
                .unwrap();
            let mut bytes = Vec::new();
            let header_end = loop {
                let mut buffer = [0u8; 1024];
                let size = stream.read(&mut buffer).unwrap();
                assert!(size > 0 && bytes.len() < 16_384);
                bytes.extend_from_slice(&buffer[..size]);
                if let Some(end) = bytes.windows(4).position(|chunk| chunk == b"\r\n\r\n") {
                    break end + 4;
                }
            };
            let headers = String::from_utf8(bytes[..header_end].to_vec()).unwrap();
            let length = headers
                .lines()
                .find_map(|line| {
                    let (name, value) = line.split_once(':')?;
                    name.eq_ignore_ascii_case("content-length")
                        .then(|| value.trim().parse::<usize>().unwrap())
                })
                .unwrap_or(0);
            while bytes.len() < header_end + length {
                let mut buffer = [0u8; 1024];
                let size = stream.read(&mut buffer).unwrap();
                assert!(size > 0);
                bytes.extend_from_slice(&buffer[..size]);
            }
            let body = if length == 0 {
                Value::Null
            } else {
                serde_json::from_slice(&bytes[header_end..header_end + length]).unwrap()
            };
            requests.push((
                headers.lines().next().unwrap().to_owned(),
                headers
                    .to_ascii_lowercase()
                    .contains("authorization: bearer fixture-secret"),
                body,
            ));
            let body = response.to_string();
            write!(stream,"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",body.len()).unwrap();
        }
        requests
    });
    let client = Client::for_test_server(&base);
    let action:PullRequestAction=serde_json::from_value(json!({"kind":"create","title":"New request","body":"Review scope","base":"trunk","draft":true,"headOid":head()})).unwrap();
    let result = super::action(&client, &repository(), "feature/review", &action).await;
    let requests = server.join().unwrap();
    assert_eq!(result.unwrap()["iid"], 7);
    assert!(requests[1].0.starts_with(
        "GET /api/v4/projects/team%2Fsubgroup%2Fproject/repository/branches/feature%2Freview "
    ));
    assert!(requests[2]
        .0
        .starts_with("POST /api/v4/projects/team%2Fsubgroup%2Fproject/merge_requests "));
    assert!(requests.iter().all(|request| request.1));
    assert_eq!(
        requests[2].2,
        json!({"source_branch":"feature/review","target_branch":"trunk","title":"Draft: New request","description":"Review scope"})
    );
}
