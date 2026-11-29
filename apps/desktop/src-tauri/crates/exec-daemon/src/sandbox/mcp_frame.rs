//! Bidirectional NDJSON framing with a per-frame read and allocation limit.

use std::io;
use std::time::Duration;

use tokio::io::{AsyncBufRead, AsyncBufReadExt, AsyncWrite, AsyncWriteExt};

const MAX_FRAME_BYTES: usize = 512 * 1024;
const FRAME_IO_TIMEOUT: Duration = Duration::from_secs(120);

pub(super) async fn read_frame(
    reader: &mut (impl AsyncBufRead + Unpin),
    frame: &mut Vec<u8>,
) -> io::Result<bool> {
    frame.clear();
    tokio::time::timeout(FRAME_IO_TIMEOUT, async {
        loop {
            let available = reader.fill_buf().await?;
            if available.is_empty() {
                return if frame.is_empty() {
                    Ok(false)
                } else {
                    Err(io::ErrorKind::UnexpectedEof.into())
                };
            }
            let newline = available.iter().position(|byte| *byte == b'\n');
            let n = newline.map_or(available.len(), |offset| offset + 1);
            if n > MAX_FRAME_BYTES - frame.len() {
                return Err(io::ErrorKind::InvalidData.into());
            }
            if frame.capacity() - frame.len() < n {
                let remaining = MAX_FRAME_BYTES - frame.capacity();
                let extra = n.max(frame.capacity()).min(remaining);
                let needed_capacity = frame.capacity() + extra;
                frame
                    .try_reserve_exact(needed_capacity - frame.len())
                    .map_err(io::Error::other)?;
            }
            frame.extend_from_slice(&available[..n]);
            reader.consume(n);
            if newline.is_some() {
                return Ok(true);
            }
        }
    })
    .await
    .map_err(|_| io::ErrorKind::TimedOut)?
}

pub(super) async fn write_frame(
    writer: &mut (impl AsyncWrite + Unpin),
    frame: &[u8],
) -> io::Result<()> {
    tokio::time::timeout(FRAME_IO_TIMEOUT, writer.write_all(frame))
        .await
        .map_err(|_| io::ErrorKind::TimedOut)?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn a_complete_frame_fits_the_configured_read_budget() {
        let mut frame = vec![b' '; MAX_FRAME_BYTES];
        frame[MAX_FRAME_BYTES - 1] = b'\n';
        let mut output = Vec::new();
        let mut reader = tokio::io::BufReader::new(frame.as_slice());
        assert!(read_frame(&mut reader, &mut output).await.unwrap());
        assert_eq!(output.len(), MAX_FRAME_BYTES);

        // An incomplete frame at the same boundary leaves no room for its newline.
        frame[MAX_FRAME_BYTES - 1] = b' ';
        frame.push(b'\n');
        let mut reader = tokio::io::BufReader::new(frame.as_slice());
        assert_eq!(
            read_frame(&mut reader, &mut output)
                .await
                .unwrap_err()
                .kind(),
            io::ErrorKind::InvalidData
        );
        assert!(output.capacity() <= MAX_FRAME_BYTES);
    }
}
