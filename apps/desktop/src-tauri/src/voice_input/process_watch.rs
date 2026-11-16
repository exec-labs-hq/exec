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
            eprintln!("[voice-input] writer stalled; stopping process tree");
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
        for line in BufReader::new(stderr).lines() {
            match line {
                Ok(line) => eprintln!("[voice-input] {line}"),
                Err(_) => return,
            }
        }
    });
}
