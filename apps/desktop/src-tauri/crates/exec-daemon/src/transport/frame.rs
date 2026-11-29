//! Line-delimited JSON framing shared by both protocol lanes.
//!
//! One JSON object per line matches the Harness Host framing shape, so the
//! daemon never invents a second wire encoding. A frame is bounded: an
//! oversized line is refused rather than buffered without limit.

use std::io::{self, BufRead, Write};

/// The largest single frame the daemon will read. A well-behaved client stays
/// far below this; the bound exists so a hostile or broken peer cannot force
/// unbounded memory growth on the read path.
pub const MAX_FRAME_BYTES: usize = 8 * 1024 * 1024;

/// Reads one newline-delimited JSON value.
///
/// Returns `Ok(None)` on a clean end of stream so the caller can distinguish a
/// closed peer from a protocol error.
pub fn read_frame<R: BufRead>(reader: &mut R) -> io::Result<Option<serde_json::Value>> {
    let mut line = Vec::with_capacity(256);
    let read = read_bounded_line(reader, &mut line)?;
    if read == 0 {
        return Ok(None);
    }
    if line.last() == Some(&b'\n') {
        line.pop();
        if line.last() == Some(&b'\r') {
            line.pop();
        }
    }
    if line.is_empty() {
        // A blank keepalive line is not a value; skip to the next frame.
        return read_frame(reader);
    }
    let value = serde_json::from_slice(&line)
        .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))?;
    Ok(Some(value))
}

fn read_bounded_line<R: BufRead>(reader: &mut R, out: &mut Vec<u8>) -> io::Result<usize> {
    let mut total = 0;
    loop {
        let available = match reader.fill_buf() {
            // Preserve bytes already consumed from this frame across a signal.
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            result => result?,
        };
        if available.is_empty() {
            return Ok(total);
        }
        match available.iter().position(|byte| *byte == b'\n') {
            Some(index) => {
                out.extend_from_slice(&available[..=index]);
                total += index + 1;
                reader.consume(index + 1);
                guard_length(total)?;
                return Ok(total);
            }
            None => {
                let len = available.len();
                out.extend_from_slice(available);
                total += len;
                reader.consume(len);
                guard_length(total)?;
            }
        }
    }
}

fn guard_length(total: usize) -> io::Result<()> {
    if total > MAX_FRAME_BYTES {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "frame exceeds the maximum allowed size",
        ));
    }
    Ok(())
}

/// Writes one JSON value followed by a newline and flushes it.
pub fn write_frame<W: Write, T: serde::Serialize>(writer: &mut W, value: &T) -> io::Result<()> {
    let mut bytes = serde_json::to_vec(value)
        .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))?;
    bytes.push(b'\n');
    writer.write_all(&bytes)?;
    writer.flush()
}

#[cfg(test)]
mod tests {
    use std::io::{BufReader, Read};

    use super::*;

    struct InterruptedFrame(u8);

    impl Read for InterruptedFrame {
        fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
            let part = match self.0 {
                0 => &b"{\"message\":"[..],
                1 => {
                    self.0 += 1;
                    return Err(io::ErrorKind::Interrupted.into());
                }
                2 => &b"\"hello\"}\n{\"next\":true}\n"[..],
                _ => return Ok(0),
            };
            self.0 += 1;
            buffer[..part.len()].copy_from_slice(part);
            Ok(part.len())
        }
    }

    #[test]
    fn split_frame_survives_an_interrupted_read() {
        let mut reader = BufReader::new(InterruptedFrame(0));
        assert_eq!(
            read_frame(&mut reader).unwrap(),
            Some(serde_json::json!({ "message": "hello" }))
        );
        assert_eq!(
            read_frame(&mut reader).unwrap(),
            Some(serde_json::json!({ "next": true }))
        );
        assert_eq!(read_frame(&mut reader).unwrap(), None);
    }
}
