//! Bounded stream readers for `exec-media`: 64 KiB stdout NDJSON lines, 16 KiB stderr tail.

use std::collections::VecDeque;
use std::io;

use tokio::io::{AsyncRead, AsyncReadExt};

use super::helper_types::HelperProgress;

pub const MAX_STDOUT_LINE_BYTES: usize = 64 * 1024;
pub const MAX_STDERR_TAIL_BYTES: usize = 16 * 1024;
const IO_CHUNK_BYTES: usize = 8 * 1024;

#[derive(Debug)]
pub struct BoundedTail {
    bytes: VecDeque<u8>,
    limit: usize,
    truncated: bool,
}

impl BoundedTail {
    pub fn new(limit: usize) -> Self {
        Self {
            bytes: VecDeque::with_capacity(limit.min(MAX_STDERR_TAIL_BYTES)),
            limit,
            truncated: false,
        }
    }

    pub fn push(&mut self, chunk: &[u8]) {
        if self.limit == 0 {
            if !chunk.is_empty() {
                self.truncated = true;
            }
            return;
        }
        if chunk.len() >= self.limit {
            if chunk.len() > self.limit || !self.bytes.is_empty() {
                self.truncated = true;
            }
            self.bytes.clear();
            let start = chunk.len() - self.limit;
            self.bytes.extend(chunk[start..].iter().copied());
            return;
        }
        let overflow = self
            .bytes
            .len()
            .saturating_add(chunk.len())
            .saturating_sub(self.limit);
        if overflow > 0 {
            self.bytes.drain(..overflow);
            self.truncated = true;
        }
        self.bytes.extend(chunk.iter().copied());
    }

    pub fn as_lossy_string(&self) -> String {
        let collected: Vec<u8> = self.bytes.iter().copied().collect();
        String::from_utf8_lossy(&collected).into_owned()
    }

    pub fn len(&self) -> usize {
        self.bytes.len()
    }

    pub fn is_empty(&self) -> bool {
        self.bytes.is_empty()
    }

    pub fn is_truncated(&self) -> bool {
        self.truncated
    }
}

#[derive(Debug)]
pub enum StdoutReadOutcome {
    Eof,
    LineLimitExceeded { limit: usize },
    IoError(io::Error),
}

pub async fn drain_stderr<R: AsyncRead + Unpin>(mut reader: R, limit: usize) -> (String, bool) {
    let mut tail = BoundedTail::new(limit);
    let mut buf = [0_u8; IO_CHUNK_BYTES];
    loop {
        match reader.read(&mut buf).await {
            Ok(0) | Err(_) => break,
            Ok(count) => tail.push(&buf[..count]),
        }
    }
    (tail.as_lossy_string(), tail.is_truncated())
}

pub async fn read_stdout_ndjson<R, F>(
    mut reader: R,
    line_limit: usize,
    mut on_progress: F,
) -> StdoutReadOutcome
where
    R: AsyncRead + Unpin,
    F: FnMut(HelperProgress) + Send,
{
    let mut buf = [0_u8; IO_CHUNK_BYTES];
    let mut line = Vec::with_capacity(line_limit.min(4096));
    loop {
        let count = match reader.read(&mut buf).await {
            Ok(0) => {
                if !line.is_empty() {
                    dispatch_progress_line(&line, &mut on_progress);
                }
                return StdoutReadOutcome::Eof;
            }
            Ok(count) => count,
            Err(err) => return StdoutReadOutcome::IoError(err),
        };
        let mut rest = &buf[..count];
        while !rest.is_empty() {
            if let Some(nl) = rest.iter().position(|&byte| byte == b'\n') {
                let segment = &rest[..nl];
                if line.len().saturating_add(segment.len()) > line_limit {
                    return StdoutReadOutcome::LineLimitExceeded { limit: line_limit };
                }
                line.extend_from_slice(segment);
                dispatch_progress_line(&line, &mut on_progress);
                line.clear();
                rest = &rest[nl + 1..];
            } else {
                if line.len().saturating_add(rest.len()) > line_limit {
                    return StdoutReadOutcome::LineLimitExceeded { limit: line_limit };
                }
                line.extend_from_slice(rest);
                break;
            }
        }
    }
}

fn dispatch_progress_line<F>(raw: &[u8], on_progress: &mut F)
where
    F: FnMut(HelperProgress),
{
    let stripped = raw.strip_suffix(b"\r").unwrap_or(raw);
    let trimmed = trim_ascii(stripped);
    if trimmed.is_empty() {
        return;
    }
    if let Ok(progress) = serde_json::from_slice::<HelperProgress>(trimmed) {
        if progress.event == "progress" && progress.pct <= 100 {
            on_progress(progress);
        }
    }
}

fn trim_ascii(bytes: &[u8]) -> &[u8] {
    let start = bytes
        .iter()
        .position(|byte| !byte.is_ascii_whitespace())
        .unwrap_or(bytes.len());
    let end = bytes
        .iter()
        .rposition(|byte| !byte.is_ascii_whitespace())
        .map_or(start, |idx| idx + 1);
    &bytes[start..end]
}
