//! Running Git for a session start: discrete arguments, no shell, a deadline,
//! and a way to stop it the moment the start is cancelled.

use std::ffi::OsStr;
use std::path::Path;
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

use exec_domain::common::bounded_command::{isolate_process_group, stop_process_group};
use exec_domain::common::command_pipe::CappedPipe;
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
    isolate_process_group(&mut command);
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
    let deadline = Instant::now() + timeout;
    let result = (|| {
        let mut stdout = CappedPipe::new(child.stdout.take().expect("piped stdout"), KEPT_BYTES)
            .map_err(|error| RunError::Failed(error.to_string()))?;
        let mut stderr = CappedPipe::new(child.stderr.take().expect("piped stderr"), KEPT_BYTES)
            .map_err(|error| RunError::Failed(error.to_string()))?;
        let mut status = None;
        loop {
            if cancel.is_cancelled() {
                return Err(RunError::Cancelled);
            }
            if Instant::now() >= deadline {
                return Err(RunError::TimedOut);
            }
            stdout
                .drain()
                .map_err(|error| RunError::Failed(error.to_string()))?;
            stderr
                .drain()
                .map_err(|error| RunError::Failed(error.to_string()))?;
            if status.is_none() {
                status = child
                    .try_wait()
                    .map_err(|error| RunError::Failed(error.to_string()))?;
            }
            if let Some(status) = status.filter(|_| stdout.is_finished() && stderr.is_finished()) {
                let output = String::from_utf8_lossy(&stdout.into_output().0).into_owned();
                let error = String::from_utf8_lossy(&stderr.into_output().0).into_owned();
                return if status.success() {
                    Ok(output)
                } else {
                    Err(RunError::Failed(error.trim().to_string()))
                };
            }
            thread::sleep(POLL.min(deadline.saturating_duration_since(Instant::now())));
        }
    })();
    if result.is_err() {
        stop_process_group(&mut child);
    }
    result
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

#[cfg(all(test, unix))]
#[path = "process_pipe_tests.rs"]
mod pipe_tests;
