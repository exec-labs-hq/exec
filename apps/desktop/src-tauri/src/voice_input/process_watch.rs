//! The two background watchers of the Voice Input Host process: one for a stuck stdin writer, one for its stderr.

use super::*;

pub(super) fn spawn_writer_watchdog(shared: &Arc<Shared>) {
    let shared = Arc::downgrade(shared);
    std::thread::Builder::new()
        .name("voice-input-writer-watchdog".into())
        .spawn(move || loop {
            std::thread::sleep(WRITER_WATCH_INTERVAL);
            let Some(shared) = shared.upgrade() else {
                return;
            };
            if shared.inner.lock().unwrap().shutting_down {
                return;
            }
            if !shared.writer.stalled(Instant::now(), WRITER_STALL_TIMEOUT) {
                continue;
            }
            if !shared.writer.claim_watchdog() {
                return;
            }
            tracing::warn!(target: "voice-input", "writer stalled; stopping process tree");
            shared.writer.mark_unhealthy();
            emit_voice_runtime_failure(&shared.app);
            if let Some(mut child) = shared.child.lock().unwrap().take() {
                kill_process_tree(&mut child);
            }
            return;
        })
        .expect("voice input writer watchdog starts");
}

pub(super) fn forward_diagnostics(stderr: std::process::ChildStderr) {
    std::thread::spawn(move || {
        let (lines, bytes) = drain_stderr(stderr);
        if bytes > 0 {
            tracing::warn!(
                target: "voice-input",
                lines,
                bytes,
                code = "stderr_output",
                "voice input child wrote stderr"
            );
        }
    });
}

pub(super) fn drain_stderr<R: std::io::Read>(mut reader: R) -> (u64, u64) {
    let mut buf = [0u8; 4096];
    let mut lines = 0u64;
    let mut bytes = 0u64;
    let mut ended_with_newline = true;
    while let Ok(read) = reader.read(&mut buf) {
        if read == 0 {
            break;
        }
        let chunk = &buf[..read];
        bytes += read as u64;
        lines += chunk.iter().filter(|&&b| b == b'\n').count() as u64;
        ended_with_newline = chunk[read - 1] == b'\n';
    }
    if bytes > 0 && !ended_with_newline {
        lines += 1;
    }
    (lines, bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn drain_stderr_counts_lines_and_bytes_without_leaking_content() {
        let payload = b"secret user transcript line 1\nsecret token line 2";
        let (lines, bytes) = drain_stderr(&payload[..]);
        assert_eq!(lines, 2);
        assert_eq!(bytes, payload.len() as u64);

        let captured = exec_runtime_logging::capture_json_lines("app", || {
            tracing::warn!(
                target: "voice-input",
                lines,
                bytes,
                code = "stderr_output",
                "voice input child wrote stderr"
            );
        });
        let text = captured[0].to_string();
        assert!(!text.contains("secret"));
        assert_eq!(captured[0]["lines"], 2);
        assert_eq!(captured[0]["bytes"], payload.len() as u64);
        assert_eq!(captured[0]["code"], "stderr_output");
    }
}
