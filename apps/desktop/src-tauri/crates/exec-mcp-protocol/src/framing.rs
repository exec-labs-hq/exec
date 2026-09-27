//! Newline-delimited JSON framing, bounded in both directions.
//!
//! MCP's stdio transport and Exec's socket both carry one JSON message per
//! line. Compact `serde_json` output never contains a raw newline, so a line
//! is always exactly one message.

use std::io::{self, BufRead, Write};

use serde::Serialize;

use crate::limits::MAX_MESSAGE_BYTES;

/// One outcome of reading a line.
#[derive(Debug, PartialEq, Eq)]
pub enum Line {
    /// A complete line, without its terminator.
    Message(Vec<u8>),
    /// A line longer than the bound. It was consumed and discarded.
    TooLarge,
    /// The peer closed its side.
    Eof,
}

/// Reads bounded lines, resumably.
///
/// A peer controls how much it sends, so a missing newline must never make
/// this allocate without limit: bytes past the bound are consumed and dropped.
/// State survives an interrupted read (a socket read timeout), so a caller
/// that polls with timeouts never loses the part of a line already read.
pub struct LineReader {
    buffer: Vec<u8>,
    too_large: bool,
    max_bytes: usize,
}

impl Default for LineReader {
    fn default() -> Self {
        Self::new(MAX_MESSAGE_BYTES)
    }
}

impl LineReader {
    pub fn new(max_bytes: usize) -> Self {
        Self {
            buffer: Vec::new(),
            too_large: false,
            max_bytes,
        }
    }

    /// Read the next line. An I/O error (including a read timeout) keeps the
    /// partial line, so calling again continues where this call stopped.
    pub fn read(&mut self, input: &mut impl BufRead) -> io::Result<Line> {
        loop {
            let (consumed, complete) = {
                let available = input.fill_buf()?;
                if available.is_empty() {
                    return Ok(self.finish_at_eof());
                }
                let newline = available.iter().position(|byte| *byte == b'\n');
                let consumed = newline.map_or(available.len(), |index| index + 1);
                let body = &available[..newline.unwrap_or(consumed)];
                if !self.too_large && self.buffer.len() + body.len() <= self.max_bytes {
                    self.buffer.extend_from_slice(body);
                } else {
                    self.too_large = true;
                    self.buffer = Vec::new();
                }
                (consumed, newline.is_some())
            };
            input.consume(consumed);
            if complete {
                return Ok(self.take());
            }
        }
    }

    fn finish_at_eof(&mut self) -> Line {
        if self.too_large || !self.buffer.is_empty() {
            self.take()
        } else {
            Line::Eof
        }
    }

    fn take(&mut self) -> Line {
        let too_large = std::mem::replace(&mut self.too_large, false);
        let line = std::mem::take(&mut self.buffer);
        if too_large {
            Line::TooLarge
        } else {
            Line::Message(line)
        }
    }
}

/// Write one message as one line and flush it. A message over the bound is
/// refused rather than sent, so a peer never has to discard it.
pub fn write_line(output: &mut impl Write, message: &impl Serialize) -> io::Result<()> {
    let mut bytes = serde_json::to_vec(message)?;
    if bytes.len() > MAX_MESSAGE_BYTES {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "message exceeds the size limit",
        ));
    }
    bytes.push(b'\n');
    output.write_all(&bytes)?;
    output.flush()
}

#[cfg(test)]
mod tests {
    use std::io::{BufReader, Cursor, Read};

    use super::{write_line, Line, LineReader};

    #[test]
    fn reads_lines_and_an_unterminated_last_line() {
        let mut input = Cursor::new(b"{\"a\":1}\n\n{\"b\":2}".to_vec());
        let mut reader = LineReader::new(64);
        assert_eq!(
            reader.read(&mut input).unwrap(),
            Line::Message(b"{\"a\":1}".to_vec())
        );
        assert_eq!(reader.read(&mut input).unwrap(), Line::Message(Vec::new()));
        assert_eq!(
            reader.read(&mut input).unwrap(),
            Line::Message(b"{\"b\":2}".to_vec())
        );
        assert_eq!(reader.read(&mut input).unwrap(), Line::Eof);
    }

    #[test]
    fn an_oversized_line_is_discarded_and_the_next_one_still_reads() {
        let mut bytes = vec![b'x'; 100];
        bytes.extend_from_slice(b"\nok\n");
        let mut input = BufReader::with_capacity(8, Cursor::new(bytes));
        let mut reader = LineReader::new(16);
        assert_eq!(reader.read(&mut input).unwrap(), Line::TooLarge);
        assert_eq!(
            reader.read(&mut input).unwrap(),
            Line::Message(b"ok".to_vec())
        );
    }

    /// Yields its bytes in pieces, failing with a timeout between pieces.
    struct Interrupted {
        pieces: Vec<&'static [u8]>,
        timed_out: bool,
    }

    impl Read for Interrupted {
        fn read(&mut self, out: &mut [u8]) -> std::io::Result<usize> {
            if !self.timed_out {
                self.timed_out = true;
                return Err(std::io::ErrorKind::WouldBlock.into());
            }
            self.timed_out = false;
            let Some(piece) = self.pieces.first().copied() else {
                return Ok(0);
            };
            self.pieces.remove(0);
            out[..piece.len()].copy_from_slice(piece);
            Ok(piece.len())
        }
    }

    #[test]
    fn a_read_timeout_mid_line_loses_nothing() {
        let source = Interrupted {
            pieces: vec![b"{\"par", b"tial\":true}\n"],
            timed_out: false,
        };
        let mut input = BufReader::new(source);
        let mut reader = LineReader::new(64);
        let line = loop {
            match reader.read(&mut input) {
                Ok(line) => break line,
                Err(error) => assert_eq!(error.kind(), std::io::ErrorKind::WouldBlock),
            }
        };
        assert_eq!(line, Line::Message(b"{\"partial\":true}".to_vec()));
    }

    #[test]
    fn writes_one_flushed_line_per_message() {
        let mut out = Vec::new();
        write_line(&mut out, &serde_json::json!({"text": "two\nlines"})).unwrap();
        assert_eq!(out, b"{\"text\":\"two\\nlines\"}\n");
    }
}
