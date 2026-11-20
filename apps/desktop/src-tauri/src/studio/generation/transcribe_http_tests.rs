#![allow(clippy::unwrap_used, clippy::expect_used)]
//! Streaming multipart HTTP transport test for `POST /v1/media/transcribe` (SL11).

use std::io::{Read, Write};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use exec_domain::cloud_api::{
    send_authorized_transcribe_part, CloudApiClient, MediaProfile, TranscribePartRequest,
};

struct TempDir(PathBuf);
impl TempDir {
    fn new() -> Self {
        let p = std::env::temp_dir().join(format!("sl11-http-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&p).unwrap();
        Self(p)
    }
    fn path(&self) -> &Path {
        &self.0
    }
}
impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[tokio::test]
async fn streaming_multipart_transcribe_uploads_wav_and_parses_words() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let captured = Arc::new(Mutex::new(String::new()));
    let captured_clone = captured.clone();

    let server = std::thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        let mut buf = Vec::new();
        let mut chunk = [0_u8; 4096];
        loop {
            let n = stream.read(&mut chunk).unwrap();
            if n == 0 {
                break;
            }
            buf.extend_from_slice(&chunk[..n]);
            if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                let head = String::from_utf8_lossy(&buf[..pos]);
                let cl: usize = head
                    .lines()
                    .find_map(|l| {
                        l.to_ascii_lowercase()
                            .strip_prefix("content-length:")
                            .and_then(|v| v.trim().parse().ok())
                    })
                    .unwrap_or(0);
                while buf.len() < pos + 4 + cl {
                    let m = stream.read(&mut chunk).unwrap();
                    if m == 0 {
                        break;
                    }
                    buf.extend_from_slice(&chunk[..m]);
                }
                break;
            }
        }
        *captured_clone.lock().unwrap() = String::from_utf8_lossy(&buf).into_owned();
        let body = r#"{"language":"en","duration_s":1.2,"words":[{"start_ms":0,"end_ms":500,"text":"Streamed"}]}"#;
        let resp = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{}",
            body.len(),
            body
        );
        stream.write_all(resp.as_bytes()).unwrap();
    });

    let temp = TempDir::new();
    let wav = temp.path().join("sample.wav");
    std::fs::write(&wav, b"RIFF____WAVEfmt dataPCM_PAYLOAD").unwrap();
    let client = CloudApiClient::new(&format!("http://{addr}")).unwrap();
    let profile = MediaProfile::audio_within(Duration::from_secs(30)).unwrap();

    let res = send_authorized_transcribe_part(
        &client,
        "tok-secret",
        TranscribePartRequest {
            wav_path: Path::new(&wav),
            model: "openrouter:openai/whisper-large-v3",
            language: Some("en"),
            idempotency_key: "gen_stream_1",
            profile,
        },
        || Ok(()),
    )
    .await
    .unwrap();

    server.join().unwrap();
    assert_eq!(res.language, "en");
    assert_eq!(res.words.len(), 1);
    assert_eq!(res.words[0].text, "Streamed");

    let wire = captured.lock().unwrap().clone();
    assert!(wire.contains("POST /v1/media/transcribe HTTP/1.1"));
    assert!(wire
        .to_ascii_lowercase()
        .contains("idempotency-key: gen_stream_1"));
    assert!(wire.contains("name=\"model\""));
    assert!(wire.contains("openrouter:openai/whisper-large-v3"));
    assert!(wire.contains("name=\"language\""));
    assert!(wire.contains("name=\"audio\"; filename=\"audio.wav\""));
    assert!(wire.contains("RIFF____WAVEfmt dataPCM_PAYLOAD"));
}
