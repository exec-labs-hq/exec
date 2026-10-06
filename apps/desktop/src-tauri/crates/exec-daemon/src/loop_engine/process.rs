//! Running Git for a session start: discrete arguments, no shell, a deadline,
//! and a way to stop it the moment the start is cancelled.

use std::ffi::OsStr;
use std::io::Read;
use std::path::Path;
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

use exec_domain::sessions::worker::CancelToken;

const POLL: Duration = Duration::from_millis(25);
/// Output kept from each stream. A runaway process cannot grow memory past it.
const KEPT_BYTES: usize = 64 * 1024;

#[derive(Debug, PartialEq, Eq)]
pub(super) enum RunError {
    Cancelled,
    TimedOut,
    /// The program could not start, or exited unsuccessfully, with its stderr.
    Failed(String),
}

fn keep(mut stream: impl Read + Send + 'static) -> thread::JoinHandle<String> {
    thread::spawn(move || {
        let mut kept = Vec::new();
        let mut buffer = [0_u8; 4096];
        while let Ok(read) = stream.read(&mut buffer) {
            if read == 0 {
                break;
            }
            // Keep reading after the cap so the child never blocks on a full pipe.
            let room = KEPT_BYTES.saturating_sub(kept.len());
            kept.extend_from_slice(&buffer[..read.min(room)]);
        }
        String::from_utf8_lossy(&kept).into_owned()
    })
}

/// Run `program` and return its stdout. Never goes through a shell.
pub(super) fn run_program<S: AsRef<OsStr>>(
    program: &str,
    directory: Option<&Path>,
    args: &[S],
    timeout: Duration,
    cancel: &CancelToken,
) -> Result<String, RunError> {
    let mut command = Command::new(program);
    if let Some(directory) = directory {
        command.current_dir(directory);
    }
    let mut child = command
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GCM_INTERACTIVE", "Never")
        .env("GIT_SSH_COMMAND", "ssh -o BatchMode=yes")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| RunError::Failed(format!("{program} could not start: {error}")))?;
    let stdout = keep(child.stdout.take().expect("piped stdout"));
    let stderr = keep(child.stderr.take().expect("piped stderr"));
    let deadline = Instant::now() + timeout;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => {}
            Err(error) => return Err(RunError::Failed(error.to_string())),
        }
        let stop = if cancel.is_cancelled() {
            Some(RunError::Cancelled)
        } else if Instant::now() >= deadline {
            Some(RunError::TimedOut)
        } else {
            None
        };
        if let Some(reason) = stop {
            let _ = child.kill();
            let _ = child.wait();
            return Err(reason);
        }
        thread::sleep(POLL);
    };
    let stdout = stdout.join().unwrap_or_default();
    let stderr = stderr.join().unwrap_or_default();
    if status.success() {
        Ok(stdout)
    } else {
        Err(RunError::Failed(stderr.trim().to_string()))
    }
}

/// `git -C <repository> <args>`.
pub(super) fn git<S: AsRef<OsStr>>(
    repository: Option<&Path>,
    args: &[S],
    timeout: Duration,
    cancel: &CancelToken,
) -> Result<String, RunError> {
    match repository {
        Some(repository) => {
            let mut full: Vec<&OsStr> = vec![OsStr::new("-C"), repository.as_os_str()];
            full.extend(args.iter().map(AsRef::as_ref));
            run_program("git", None, &full, timeout, cancel)
        }
        None => run_program("git", None, args, timeout, cancel),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SHORT: Duration = Duration::from_secs(5);

    #[test]
    fn output_is_returned_and_a_failure_carries_its_stderr() {
        let cancel = CancelToken::default();
        assert_eq!(
            run_program("echo", None, &["hello"], SHORT, &cancel)
                .unwrap()
                .trim(),
            "hello"
        );
        match run_program("git", None, &["definitely-not-a-command"], SHORT, &cancel) {
            Err(RunError::Failed(stderr)) => {
                assert!(stderr.contains("not a git command"), "{stderr}")
            }
            other => panic!("{other:?}"),
        }
        assert!(matches!(
            run_program("no-such-program-exec", None, &["x"], SHORT, &cancel),
            Err(RunError::Failed(_))
        ));
    }

    #[test]
    fn a_deadline_kills_the_process() {
        let started = Instant::now();
        let result = run_program(
            "sleep",
            None,
            &["30"],
            Duration::from_millis(150),
            &CancelToken::default(),
        );
        assert_eq!(result, Err(RunError::TimedOut));
        assert!(started.elapsed() < Duration::from_secs(5));
    }

    #[test]
    fn a_cancelled_start_kills_the_process_promptly() {
        let cancel = CancelToken::default();
        let signal = cancel.clone();
        let handle = thread::spawn(move || {
            thread::sleep(Duration::from_millis(100));
            signal.cancel();
        });
        let started = Instant::now();
        assert_eq!(
            run_program("sleep", None, &["30"], Duration::from_secs(60), &cancel),
            Err(RunError::Cancelled)
        );
        assert!(started.elapsed() < Duration::from_secs(5));
        handle.join().unwrap();
    }

    #[test]
    fn arguments_are_never_interpreted_by_a_shell() {
        let cancel = CancelToken::default();
        let out = run_program(
            "echo",
            None,
            &["$(touch /tmp/should-not-exist-exec); a;b"],
            SHORT,
            &cancel,
        )
        .unwrap();
        assert!(out.contains("$(touch"));
        assert!(!Path::new("/tmp/should-not-exist-exec").exists());
    }

    #[test]
    fn output_past_the_cap_is_dropped_without_blocking_the_child() {
        let script = "head -c 300000 /dev/zero | tr '\\0' 'a' >&2; exit 3";
        match run_program("sh", None, &["-c", script], SHORT, &CancelToken::default()) {
            Err(RunError::Failed(stderr)) => assert_eq!(stderr.len(), KEPT_BYTES),
            other => panic!("{other:?}"),
        }
    }
}

#[cfg(test)]
#[path = "process_pipe_tests.rs"]
mod pipe_tests;
