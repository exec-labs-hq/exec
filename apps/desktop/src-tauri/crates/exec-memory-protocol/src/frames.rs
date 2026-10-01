//! Length-delimited frame encoding and decoding for exec-memoryd sockets.

use std::io;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

use crate::errors::MemoryProtocolError;
use crate::limits::MAX_FRAME_BYTES;

/// Reads one length-delimited frame from the async reader.
/// Format: 4-byte big-endian length prefix, followed by payload bytes.
pub async fn read_frame<R: AsyncRead + Unpin>(
    reader: &mut R,
) -> Result<Vec<u8>, MemoryProtocolError> {
    let mut len_bytes = [0u8; 4];
    match reader.read_exact(&mut len_bytes).await {
        Ok(_) => {}
        Err(err) if err.kind() == io::ErrorKind::UnexpectedEof => {
            return Err(MemoryProtocolError::ServiceUnavailable(
                "Connection closed by peer".into(),
            ));
        }
        Err(err) => return Err(MemoryProtocolError::Internal(err.to_string())),
    }

    let length = u32::from_be_bytes(len_bytes);
    if length > MAX_FRAME_BYTES {
        return Err(MemoryProtocolError::FrameTooLarge(format!(
            "Frame length {} exceeds maximum allowed {}",
            length, MAX_FRAME_BYTES
        )));
    }

    let mut payload = vec![0u8; length as usize];
    reader
        .read_exact(&mut payload)
        .await
        .map_err(|err| MemoryProtocolError::Internal(err.to_string()))?;

    Ok(payload)
}

/// Writes one length-delimited frame to the async writer.
pub async fn write_frame<W: AsyncWrite + Unpin>(
    writer: &mut W,
    payload: &[u8],
) -> Result<(), MemoryProtocolError> {
    if payload.len() > MAX_FRAME_BYTES as usize {
        return Err(MemoryProtocolError::FrameTooLarge(format!(
            "Payload length {} exceeds maximum allowed {}",
            payload.len(),
            MAX_FRAME_BYTES
        )));
    }

    let length = payload.len() as u32;
    writer
        .write_all(&length.to_be_bytes())
        .await
        .map_err(|err| MemoryProtocolError::Internal(err.to_string()))?;

    writer
        .write_all(payload)
        .await
        .map_err(|err| MemoryProtocolError::Internal(err.to_string()))?;

    writer
        .flush()
        .await
        .map_err(|err| MemoryProtocolError::Internal(err.to_string()))?;

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[tokio::test]
    async fn frame_roundtrip_succeeds() {
        let mut buffer = Vec::new();
        let payload = b"{\"hello\":\"world\"}";
        write_frame(&mut buffer, payload).await.unwrap();

        assert_eq!(buffer.len(), 4 + payload.len());
        let mut cursor = Cursor::new(buffer);
        let decoded = read_frame(&mut cursor).await.unwrap();
        assert_eq!(decoded, payload);
    }

    #[tokio::test]
    async fn oversized_frame_fails() {
        let mut buffer = Vec::new();
        let bad_length = (MAX_FRAME_BYTES + 10).to_be_bytes();
        buffer.extend_from_slice(&bad_length);
        let mut cursor = Cursor::new(buffer);
        let result = read_frame(&mut cursor).await;
        assert!(matches!(result, Err(MemoryProtocolError::FrameTooLarge(_))));
    }
}
