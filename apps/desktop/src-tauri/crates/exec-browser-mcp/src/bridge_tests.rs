use std::io::{BufRead, BufReader, Cursor, Write};
use std::net::TcpListener;
use std::thread;

use super::{bridge, BridgeConfig, MAX_MESSAGE_BYTES};

fn endpoint(body: &'static str, expected_token: &'static str) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    thread::spawn(move || {
        let (stream, _) = listener.accept().unwrap();
        let mut reader = BufReader::new(stream.try_clone().unwrap());
        let mut line = String::new();
        let mut authorization = String::new();
        while reader.read_line(&mut line).unwrap() > 0 {
            if let Some((name, value)) = line.split_once(':') {
                if name.eq_ignore_ascii_case("authorization") {
                    authorization = value.trim().to_owned();
                }
            }
            if line == "\r\n" {
                break;
            }
            line.clear();
        }
        assert_eq!(authorization, format!("Bearer {expected_token}"));
        let mut stream = stream;
        write!(
            stream,
            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nContent-Type: application/json\r\n\r\n{}",
            body.len(),
            body
        )
        .unwrap();
        stream.flush().unwrap();
    });
    format!("http://127.0.0.1:{port}/mcp")
}

#[test]
fn proxies_stdio_json_rpc_with_bearer_from_configuration() {
    let url = endpoint(r#"{"jsonrpc":"2.0","id":1,"result":{}}"#, "test-token");
    let config = BridgeConfig::from_values(&url, "test-token").unwrap();
    let mut output = Vec::new();
    bridge(
        &config,
        &b"{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"ping\"}\n"[..],
        &mut output,
    )
    .unwrap();
    assert_eq!(
        String::from_utf8(output).unwrap(),
        "{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{}}\n"
    );
}

#[test]
fn never_relays_a_bearer_value_in_protocol_output() {
    let url = endpoint(r#"{"token":"canary-token"}"#, "canary-token");
    let config = BridgeConfig::from_values(&url, "canary-token").unwrap();
    let mut output = Vec::new();
    bridge(
        &config,
        &b"{\"jsonrpc\":\"2.0\",\"id\":9,\"method\":\"ping\"}\n"[..],
        &mut output,
    )
    .unwrap();
    let output = String::from_utf8(output).unwrap();
    assert!(!output.contains("canary-token"));
    assert!(output.contains("built-in browser is unavailable"));
}

#[test]
fn invalid_configuration_does_not_echo_the_token() {
    let error = BridgeConfig::from_values("http://localhost:1/mcp", "private-token")
        .err()
        .expect("invalid endpoint is rejected");
    assert!(!error.to_string().contains("private-token"));
}

#[test]
fn rejects_an_oversized_unterminated_request_without_buffering_it() {
    let config = BridgeConfig::from_values("http://127.0.0.1:1/mcp", "test-token").unwrap();
    let input = Cursor::new(vec![b'x'; MAX_MESSAGE_BYTES + 1]);
    let mut output = Vec::new();

    bridge(&config, input, &mut output).unwrap();

    assert!(String::from_utf8(output)
        .unwrap()
        .contains("built-in browser is unavailable"));
}
