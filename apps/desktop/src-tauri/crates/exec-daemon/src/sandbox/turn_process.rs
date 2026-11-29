//! Supervise one sandbox agent subprocess through output, exit, and cancellation.

use std::io;
use std::process::{Command, ExitStatus, Stdio};
use std::time::Duration;

use exec_domain::common::bounded_command::isolate_process_group;
use exec_domain::store::ledger::MAX_TEXT_BYTES;
use tokio::io::{AsyncRead, AsyncReadExt};
use tokio::process::Child;
use tokio::sync::watch;
use tokio::task::JoinHandle;

use super::ledger::TurnLedger;
use super::preflight::SandboxError;

const STOP_WAIT: Duration = Duration::from_secs(2);
const JOIN_WAIT: Duration = Duration::from_secs(8);

pub(super) enum ProcessOutcome {
    Exited(ExitStatus),
    LaunchFailed,
    OutputFailed,
    TimedOut,
    Cancelled,
}

#[derive(Default)]
pub(super) struct CapturedOutput {
    pub bytes: Vec<u8>,
    pub truncated: bool,
}

pub(super) struct SandboxTurn {
    cancel: watch::Sender<bool>,
    worker: Option<JoinHandle<bool>>,
}

impl SandboxTurn {
    pub(super) fn start(
        runtime: &tokio::runtime::Handle,
        mut command: Command,
        ledger: TurnLedger,
        deadline_at_ms: i64,
    ) -> Result<Self, SandboxError> {
        ledger.mark_working()?;
        ledger.emit_turn_start();
        command
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        isolate_process_group(&mut command);
        let child = {
            let _enter = runtime.enter();
            tokio::process::Command::from(command)
                .kill_on_drop(true)
                .spawn()
        };
        let child = match child {
            Ok(child) => child,
            Err(_) => {
                ledger.finish(ProcessOutcome::LaunchFailed, CapturedOutput::default());
                return Err(SandboxError::Execution(
                    "The sandbox agent could not start.".into(),
                ));
            }
        };

        let (cancel, stop) = watch::channel(false);
        let worker = runtime.spawn(async move {
            let remaining = deadline_at_ms
                .saturating_sub(chrono::Utc::now().timestamp_millis())
                .max(0);
            let (result, output) = observe(
                child,
                stop,
                Duration::from_millis(remaining as u64),
                &ledger,
            )
            .await;
            ledger.finish(result, output)
        });
        Ok(Self {
            cancel,
            worker: Some(worker),
        })
    }

    pub(super) fn is_running(&self) -> bool {
        self.worker
            .as_ref()
            .is_some_and(|worker| !worker.is_finished())
    }

    pub(super) fn request_stop(&self) {
        let _ = self.cancel.send(true);
    }

    pub(super) async fn join(mut self) -> bool {
        let Some(mut worker) = self.worker.take() else {
            return true;
        };
        match tokio::time::timeout(JOIN_WAIT, &mut worker).await {
            Ok(Ok(committed)) => committed,
            Ok(Err(_)) => false,
            Err(_) => {
                worker.abort();
                false
            }
        }
    }
}

impl Drop for SandboxTurn {
    fn drop(&mut self) {
        self.request_stop();
    }
}

async fn observe(
    mut child: Child,
    mut stop: watch::Receiver<bool>,
    budget: Duration,
    ledger: &TurnLedger,
) -> (ProcessOutcome, CapturedOutput) {
    let mut captured = CapturedOutput::default();
    let process_group = child.id();
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let wait = async {
        let stdout = stdout.ok_or(io::ErrorKind::BrokenPipe)?;
        let stderr = stderr.ok_or(io::ErrorKind::BrokenPipe)?;
        let (status, (), ()) = tokio::try_join!(
            child.wait(),
            capture_stdout(stdout, &mut captured, ledger),
            drain_stderr(stderr, ledger),
        )?;
        Ok::<_, io::Error>(status)
    };
    let result = tokio::select! {
        biased;
        result = tokio::time::timeout(budget, wait) => match result {
            Ok(Ok(status)) => ProcessOutcome::Exited(status),
            Ok(Err(_)) => ProcessOutcome::OutputFailed,
            Err(_) => ProcessOutcome::TimedOut,
        },
        _ = stop.changed() => ProcessOutcome::Cancelled,
    };
    if !matches!(result, ProcessOutcome::Exited(_)) {
        if let Some(id) = process_group {
            // The group was created for this owned invocation. The container's
            // own processes are separately reaped by Podman teardown.
            unsafe { libc::kill(-(id as libc::pid_t), libc::SIGKILL) };
        }
        let _ = tokio::time::timeout(STOP_WAIT, child.wait()).await;
    }
    (result, captured)
}

async fn capture_stdout(
    mut stream: impl AsyncRead + Unpin,
    captured: &mut CapturedOutput,
    ledger: &TurnLedger,
) -> io::Result<()> {
    let mut chunk = [0; 8192];
    let mut emitted = 0;
    loop {
        let read = stream.read(&mut chunk).await?;
        if read == 0 {
            ledger.emit_stdout(&captured.bytes[emitted..]);
            return Ok(());
        }
        let accepted = read.min(MAX_TEXT_BYTES - captured.bytes.len());
        captured.bytes.extend_from_slice(&chunk[..accepted]);
        captured.truncated |= accepted < read;
        let pending = &captured.bytes[emitted..];
        let complete = complete_utf8_prefix(pending);
        ledger.emit_stdout(&pending[..complete]);
        emitted += complete;
    }
}

async fn drain_stderr(mut stream: impl AsyncRead + Unpin, ledger: &TurnLedger) -> io::Result<()> {
    let mut chunk = [0; 8192];
    if stream.read(&mut chunk).await? != 0 {
        ledger.emit_diagnostic_activity();
        while stream.read(&mut chunk).await? != 0 {}
    }
    Ok(())
}

fn complete_utf8_prefix(bytes: &[u8]) -> usize {
    let mut consumed = 0;
    loop {
        match std::str::from_utf8(&bytes[consumed..]) {
            Ok(_) => return bytes.len(),
            Err(error) => {
                consumed += error.valid_up_to();
                let Some(invalid) = error.error_len() else {
                    // Hold an incomplete character until the next read.
                    return consumed;
                };
                consumed += invalid;
            }
        }
    }
}
