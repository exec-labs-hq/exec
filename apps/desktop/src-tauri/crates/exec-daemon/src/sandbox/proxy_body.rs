//! Stream approved inference responses with bounded bytes and no response accumulation.

use std::io;

use tokio::io::{AsyncWrite, AsyncWriteExt};

use super::proxy_http::write_status;

const MAX_RESPONSE_BYTES: u64 = 32 * 1024 * 1024;

pub(super) async fn forward_response(
    stream: &mut (impl AsyncWrite + Unpin),
    mut response: reqwest::Response,
) -> io::Result<()> {
    if response
        .content_length()
        .is_some_and(|size| size > MAX_RESPONSE_BYTES)
    {
        return write_status(stream, 502, "inference response too large").await;
    }
    let status = response.status().as_u16();
    let content_type = response
        .headers()
        .get("content-type")
        .and_then(|value| value.to_str().ok())
        .unwrap_or("application/json");
    let head = format!(
        "HTTP/1.1 {status} OK\r\nContent-Type: {content_type}\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n"
    );
    stream.write_all(head.as_bytes()).await?;
    let mut remaining = MAX_RESPONSE_BYTES;
    while let Some(chunk) = response.chunk().await.map_err(io::Error::other)? {
        remaining = remaining
            .checked_sub(chunk.len() as u64)
            .ok_or(io::ErrorKind::InvalidData)?;
        if chunk.is_empty() {
            continue;
        }
        stream
            .write_all(format!("{:x}\r\n", chunk.len()).as_bytes())
            .await?;
        stream.write_all(&chunk).await?;
        stream.write_all(b"\r\n").await?;
    }
    stream.write_all(b"0\r\n\r\n").await
}
