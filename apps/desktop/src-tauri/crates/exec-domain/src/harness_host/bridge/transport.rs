use super::*;

/// Read lines until `ready`, `fatal`, EOF, or the deadline.
///
/// Runs on a dedicated reader thread. The spawning caller uses `recv_timeout`
/// and kills the process tree on expiry, which is the only reliable way to
/// unblock a `read_line` on a pipe.
pub(super) fn handshake<R: BufRead>(
    reader: &mut R,
    timeout: Duration,
) -> Result<HostReady, String> {
    let deadline = Instant::now() + timeout;
    let mut line = String::new();
    loop {
        line.clear();
        match reader.read_line(&mut line) {
            Ok(0) => return Err("the coding agent host stopped before it was ready".into()),
            Ok(_) => {}
            Err(error) => {
                return Err(format!(
                    "could not read from the coding agent host: {error}"
                ))
            }
        }
        if Instant::now() > deadline {
            return Err("the coding agent host did not start in time".into());
        }
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        match protocol::decode(trimmed) {
            Ok(HarnessHostToHost::ReadyMsg(ready)) => {
                let version = u32::try_from(ready.v).unwrap_or(0);
                if version != HARNESS_PROTOCOL_VERSION {
                    return Err(
                        "Exec and its coding agent host are different versions. Restart Exec."
                            .into(),
                    );
                }
                return Ok(HostReady {
                    protocol_version: version,
                    host_version: ready.host_version,
                    packs: ready.packs,
                });
            }
            Ok(HarnessHostToHost::FatalMsg(fatal)) => return Err(fatal.message),
            // Anything else before `ready` is noise. Ignoring it rather than
            // failing keeps a stray diagnostic from blocking boot.
            Ok(_) => continue,
            Err(error) => {
                return Err(format!(
                    "the coding agent host sent an unusable reply: {error}"
                ))
            }
        }
    }
}

pub(super) fn spawn_reader(shared: Arc<Shared>, reader: BufReader<ChildStdout>) {
    *shared.reader_finished.0.lock().unwrap() = false;
    std::thread::Builder::new()
        .name("harness-host-reader".into())
        .spawn(move || {
            let mut lines = reader;
            let mut line = String::new();
            loop {
                line.clear();
                match lines.read_line(&mut line) {
                    Ok(0) | Err(_) => break,
                    Ok(_) => {}
                }
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                match protocol::decode(trimmed) {
                    Err(error) => {
                        if !shared.handle_decode_fault(trimmed, format!("{error}")) {
                            break;
                        }
                    }
                    Ok(frame) => {
                        if !shared.accept(frame) {
                            break;
                        }
                    }
                }
            }
            shared.fail_all_pending(HarnessFailure {
                code: protocol::HarnessFailureCode::InternalError,
                message: "Exec lost its connection to the coding agent.".into(),
                retryable: true,
            });
            shared.content_worker.drain();
            shared.observer.disconnected();
            shared.stop.mark_reader_cleaned();
            *shared.reader_finished.0.lock().unwrap() = true;
            shared.reader_finished.1.notify_all();
        })
        .expect("harness host reader thread starts");
}

/// Watch for a wedged pipe. A blocked OS write cannot be cancelled, so the only
/// way out is an independent observer that escalates to killing the tree.
pub(super) fn spawn_writer_watchdog(shared: &Arc<Shared>) {
    let weak = Arc::downgrade(shared);
    std::thread::Builder::new()
        .name("harness-host-writer-watchdog".into())
        .spawn(move || loop {
            std::thread::sleep(Duration::from_millis(100));
            let Some(shared) = weak.upgrade() else { return };
            if *shared.shutting_down.lock().unwrap() {
                return;
            }
            if !shared.writer.stalled(Instant::now(), WRITER_STALL_TIMEOUT) {
                continue;
            }
            if !shared.writer.claim_watchdog() {
                return;
            }
            eprintln!(
                "[harness-host] writer made no progress for {WRITER_STALL_TIMEOUT:?}; terminating"
            );
            if let Some(mut child) = shared.child.lock().unwrap().take() {
                if kill_tree(&mut child) {
                    shared.stop.mark_process_reaped();
                }
            }
            return;
        })
        .expect("harness host writer watchdog starts");
}

/// Copy the host's diagnostics into our log. stdout is protocol only, so this is
/// the only channel the host has for anything human-readable.
pub(super) fn forward_stderr(stderr: std::process::ChildStderr) {
    std::thread::Builder::new()
        .name("harness-host-stderr".into())
        .spawn(move || {
            for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                eprintln!("{}", harness_host_diagnostic(&line));
            }
        })
        .expect("harness host stderr thread starts");
}

pub(super) fn harness_host_diagnostic(line: &str) -> String {
    if line.starts_with("[harness-host]") {
        line.to_owned()
    } else {
        format!("[harness-host] {line}")
    }
}

/// Kill the whole process group and reap it.
///
/// A negative pid means "the group led by |pid|", so one syscall fells `tsx`, the
/// `node` it wraps, and every vendor CLI beneath. Killing only the wrapper would
/// leave a headless agent running against the user's worktree.
///
/// Returns whether `child.wait()` reaped the group LEADER. Signal and kill errors stay ignored exactly as
/// before; an `Err` from `wait` (for example `ECHILD`) is reported as `false` and is never proof of reaping.
pub(super) fn kill_tree(child: &mut Child) -> bool {
    #[cfg(unix)]
    unsafe {
        libc::kill(-(child.id() as i32), libc::SIGKILL);
    }
    let _ = child.kill();
    child.wait().is_ok()
}
