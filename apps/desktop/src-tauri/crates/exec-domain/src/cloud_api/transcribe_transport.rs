//! Streaming multipart upload for `POST v1/media/transcribe` (SL11).
//!
//! Streams a `<= 25 MiB` 16 kHz mono WAV part in 64 KiB chunks directly from `tokio::fs::File`
//! via `http_body::Body` (`reqwest::Body::wrap`) without buffering whole-file bytes in RAM.

use std::io;
use std::path::Path;
use std::pin::Pin;
use std::task::{Context, Poll};

use bytes::Bytes;
use http_body::{Body as HttpBody, Frame};
use serde::{Deserialize, Serialize};
use tokio::fs::File;
use tokio::io::{AsyncRead, ReadBuf};

use super::errors::{cloud_unavailable, server_error};
use super::profile::{MediaProfile, IMAGE_ERROR_MAX_BYTES};
use super::telemetry::CallTrace;
use super::CloudApiClient;
use crate::reliability::ServiceError;

pub const TRANSCRIBE_MAX_PART_BYTES: u64 = 25 * 1024 * 1024;
const STREAM_CHUNK_BYTES: usize = 64 * 1024;
const MAX_JSON_RESPONSE_BYTES: usize = 2 * 1024 * 1024;

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
pub struct TranscribeWord {
    pub start_ms: i64,
    pub end_ms: i64,
    pub text: String,
}

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
pub struct TranscribePartResponse {
    #[serde(default)]
    pub language: String,
    #[serde(default)]
    pub duration_s: f64,
    #[serde(default)]
    pub words: Vec<TranscribeWord>,
}

pub struct TranscribePartRequest<'a> {
    pub wav_path: &'a Path,
    pub model: &'a str,
    pub language: Option<&'a str>,
    pub idempotency_key: &'a str,
    pub profile: MediaProfile,
}

enum MultipartPhase {
    Prologue,
    File,
    Epilogue,
    Done,
}

struct MultipartStreamBody {
    prologue: Bytes,
    file: File,
    remaining_file: u64,
    epilogue: Bytes,
    phase: MultipartPhase,
    buf: Vec<u8>,
}

impl HttpBody for MultipartStreamBody {
    type Data = Bytes;
    type Error = io::Error;

    fn poll_frame(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
    ) -> Poll<Option<Result<Frame<Self::Data>, Self::Error>>> {
        let this = &mut *self;
        loop {
            match this.phase {
                MultipartPhase::Prologue => {
                    this.phase = MultipartPhase::File;
                    if !this.prologue.is_empty() {
                        return Poll::Ready(Some(Ok(Frame::data(this.prologue.clone()))));
                    }
                }
                MultipartPhase::File => {
                    if this.remaining_file == 0 {
                        this.phase = MultipartPhase::Epilogue;
                        continue;
                    }
                    let cap = STREAM_CHUNK_BYTES.min(this.remaining_file as usize);
                    if this.buf.len() < cap {
                        this.buf.resize(cap, 0);
                    }
                    let mut read_buf = ReadBuf::new(&mut this.buf[..cap]);
                    match Pin::new(&mut this.file).poll_read(cx, &mut read_buf) {
                        Poll::Pending => return Poll::Pending,
                        Poll::Ready(Err(err)) => return Poll::Ready(Some(Err(err))),
                        Poll::Ready(Ok(())) => {
                            let filled = read_buf.filled();
                            if filled.is_empty() {
                                return Poll::Ready(Some(Err(io::Error::new(
                                    io::ErrorKind::UnexpectedEof,
                                    "WAV file truncated mid-stream",
                                ))));
                            }
                            this.remaining_file -= filled.len() as u64;
                            return Poll::Ready(Some(Ok(Frame::data(Bytes::copy_from_slice(
                                filled,
                            )))));
                        }
                    }
                }
                MultipartPhase::Epilogue => {
                    this.phase = MultipartPhase::Done;
                    return Poll::Ready(Some(Ok(Frame::data(this.epilogue.clone()))));
                }
                MultipartPhase::Done => return Poll::Ready(None),
            }
        }
    }
}

fn sanitize_field(val: &str) -> Result<&str, ServiceError> {
    if val.is_empty() || val.len() > 256 || val.contains('\r') || val.contains('\n') {
        return Err(ServiceError::new(
            "invalid_request",
            "Transcription field is invalid.",
            false,
        ));
    }
    Ok(val)
}

pub fn part_too_large() -> ServiceError {
    ServiceError::new(
        "audio_too_large",
        "Extracted audio part exceeds the 25 MB limit.",
        false,
    )
}

pub async fn send_authorized_transcribe_part<F>(
    client: &CloudApiClient,
    bearer_token: &str,
    request: TranscribePartRequest<'_>,
    before_dispatch: F,
) -> Result<TranscribePartResponse, ServiceError>
where
    F: FnOnce() -> Result<(), ServiceError>,
{
    let model = sanitize_field(request.model)?;
    let language = match request.language {
        Some(lang) => Some(sanitize_field(lang)?),
        None => None,
    };
    let idem_key = sanitize_field(request.idempotency_key)?;

    let meta = tokio::fs::metadata(request.wav_path)
        .await
        .map_err(|_| ServiceError::new("unavailable", "Extracted audio is unreadable.", false))?;
    let file_len = meta.len();
    if file_len == 0 || file_len > TRANSCRIBE_MAX_PART_BYTES {
        return Err(part_too_large());
    }
    let file = File::open(request.wav_path)
        .await
        .map_err(|_| ServiceError::new("unavailable", "Extracted audio is unreadable.", false))?;

    let boundary = format!("exec-tx-{}", uuid::Uuid::new_v4().simple());
    let mut prologue = format!(
        "--{boundary}\r\nContent-Disposition: form-data; name=\"model\"\r\n\r\n{model}\r\n"
    );
    if let Some(lang) = language {
        prologue.push_str(&format!(
            "--{boundary}\r\nContent-Disposition: form-data; name=\"language\"\r\n\r\n{lang}\r\n"
        ));
    }
    prologue.push_str(&format!(
        "--{boundary}\r\nContent-Disposition: form-data; name=\"audio\"; filename=\"audio.wav\"\r\nContent-Type: audio/wav\r\n\r\n"
    ));
    let epilogue = format!("\r\n--{boundary}--\r\n");
    let content_length = (prologue.len() as u64)
        .saturating_add(file_len)
        .saturating_add(epilogue.len() as u64);

    let url = client.url(&["v1", "media", "transcribe"], &[])?;
    let stream_body = MultipartStreamBody {
        prologue: Bytes::from(prologue),
        file,
        remaining_file: file_len,
        epilogue: Bytes::from(epilogue),
        phase: MultipartPhase::Prologue,
        buf: Vec::new(),
    };

    let trace = CallTrace::start();
    let outgoing = client
        .image_http
        .post(url)
        .bearer_auth(bearer_token)
        .header("traceparent", trace.traceparent())
        .timeout(request.profile.deadline())
        .header(
            reqwest::header::CONTENT_TYPE,
            format!("multipart/form-data; boundary={boundary}"),
        )
        .header(reqwest::header::CONTENT_LENGTH, content_length)
        .header("Idempotency-Key", idem_key)
        .body(reqwest::Body::wrap(stream_body));

    before_dispatch()?;
    const SEGMENTS: [&str; 3] = ["v1", "media", "transcribe"];
    let mut response = outgoing.send().await.map_err(|error| {
        trace.unreachable(&reqwest::Method::POST, &SEGMENTS, &error);
        cloud_unavailable()
    })?;
    let status = response.status();
    trace.responded(
        &reqwest::Method::POST,
        &SEGMENTS,
        status,
        response.headers(),
    );
    let max_resp = if status.is_success() {
        MAX_JSON_RESPONSE_BYTES
    } else {
        IMAGE_ERROR_MAX_BYTES
    };
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| cloud_unavailable())? {
        if body.len().saturating_add(chunk.len()) > max_resp {
            return Err(ServiceError::new(
                "cloud_response_too_large",
                "Transcription response exceeded size limit.",
                false,
            ));
        }
        body.extend_from_slice(&chunk);
    }
    if !status.is_success() {
        return Err(server_error(status, &body));
    }
    serde_json::from_slice(&body).map_err(|_| {
        ServiceError::new(
            "invalid_audio_response",
            "The caption service returned an unreadable response. Try again.",
            false,
        )
    })
}
