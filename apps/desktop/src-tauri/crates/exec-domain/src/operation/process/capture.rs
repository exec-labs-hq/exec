use std::collections::VecDeque;
use std::sync::{Arc, Mutex};

use tokio::io::{AsyncRead, AsyncReadExt};
use tokio::task::JoinHandle;
use tokio::time;

use super::types::{ProgressChunk, ProgressSender};
use super::{
    ProcessOutput, ProcessStream, PIPE_DRAIN_GRACE, PROGRESS_TEXT_BYTES, READ_CHUNK_BYTES,
};

#[derive(Debug)]
pub(super) struct BoundedTail {
    bytes: VecDeque<u8>,
    limit: usize,
    truncated: bool,
}

impl BoundedTail {
    pub(super) fn new(limit: usize) -> Self {
        Self {
            bytes: VecDeque::with_capacity(limit.min(64 * 1024)),
            limit,
            truncated: false,
        }
    }

    fn push(&mut self, chunk: &[u8]) {
        if chunk.len() >= self.limit {
            self.bytes.clear();
            self.bytes.extend(
                chunk[chunk.len().saturating_sub(self.limit)..]
                    .iter()
                    .copied(),
            );
            self.truncated = true;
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

    fn snapshot(&self) -> (String, bool) {
        let bytes = self.bytes.iter().copied().collect::<Vec<_>>();
        (String::from_utf8_lossy(&bytes).into_owned(), self.truncated)
    }
}

#[derive(Debug)]
pub(super) struct Captures {
    pub(super) stdout: BoundedTail,
    pub(super) stderr: BoundedTail,
}

pub(super) async fn drain_pipe<R: AsyncRead + Unpin>(
    mut reader: R,
    stream: ProcessStream,
    captures: Arc<Mutex<Captures>>,
    progress_sender: ProgressSender,
) {
    let mut buffer = [0_u8; READ_CHUNK_BYTES];
    loop {
        let count = match reader.read(&mut buffer).await {
            Ok(0) | Err(_) => return,
            Ok(count) => count,
        };
        let chunk = &buffer[..count];
        if let Ok(mut captures) = captures.lock() {
            match stream {
                ProcessStream::Stdout => captures.stdout.push(chunk),
                ProcessStream::Stderr => captures.stderr.push(chunk),
            }
        }
        if chunk.iter().any(|byte| !byte.is_ascii_whitespace()) {
            let text_bytes = &chunk[..chunk.len().min(PROGRESS_TEXT_BYTES)];
            let _ = progress_sender.try_send(ProgressChunk {
                stream,
                text: String::from_utf8_lossy(text_bytes).into_owned(),
            });
        }
    }
}

pub(super) async fn finish_pipe_tasks(
    mut stdout_task: JoinHandle<()>,
    mut stderr_task: JoinHandle<()>,
) {
    if time::timeout(PIPE_DRAIN_GRACE, async {
        let _ = (&mut stdout_task).await;
        let _ = (&mut stderr_task).await;
    })
    .await
    .is_err()
    {
        stdout_task.abort();
        stderr_task.abort();
    }
}

pub(super) fn output_snapshot(
    captures: &Arc<Mutex<Captures>>,
    exit_code: Option<i32>,
) -> ProcessOutput {
    let captures = match captures.lock() {
        Ok(captures) => captures,
        Err(poisoned) => poisoned.into_inner(),
    };
    let (stdout, stdout_truncated) = captures.stdout.snapshot();
    let (stderr, stderr_truncated) = captures.stderr.snapshot();
    ProcessOutput {
        exit_code,
        stdout,
        stderr,
        stdout_truncated,
        stderr_truncated,
    }
}
