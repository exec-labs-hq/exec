use std::process::Stdio;
use std::sync::{Arc, Mutex};

use tokio::process::Command;
use tokio::sync::mpsc;
use tokio::time::{self, Instant};

use super::capture::{drain_pipe, finish_pipe_tasks, output_snapshot, BoundedTail, Captures};
use super::termination::{configure_process_group, terminate_process_tree};
use super::{
    OperationCancellation, ProcessFailure, ProcessFailureKind, ProcessOutput, ProcessStream,
    EXIT_POLL_INTERVAL, PROGRESS_CHANNEL_CAPACITY,
};
use crate::reliability::ServiceError;

/// Run one process under cancellation and progress-aware deadline supervision.
/// Non-zero exit is a structured failure; raw output stays on `ProcessFailure`
/// for bounded diagnostics and must not be copied directly into user messages.
pub async fn run(
    spec: super::ProcessSpec,
    cancellation: Option<OperationCancellation>,
) -> Result<ProcessOutput, ProcessFailure> {
    let mut command = Command::new(&spec.program);
    command
        .args(&spec.args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    if let Some(cwd) = &spec.cwd {
        command.current_dir(cwd);
    }
    command.envs(&spec.env);
    configure_process_group(&mut command);

    let mut child = command.spawn().map_err(|_| {
        ProcessFailure::without_output(
            ProcessFailureKind::Spawn,
            ServiceError::new(
                "process_failed",
                "The required process could not be started.",
                true,
            ),
        )
    })?;
    // Track before any other fallible step so exit teardown can reach this
    // child even if pipe setup fails; the guard untracks on every return path.
    let _tracked = child
        .id()
        .map(|process_id| spec.registry.track_group(process_id));
    let stdout = child.stdout.take().ok_or_else(|| {
        ProcessFailure::without_output(ProcessFailureKind::Spawn, ServiceError::internal())
    })?;
    let stderr = child.stderr.take().ok_or_else(|| {
        ProcessFailure::without_output(ProcessFailureKind::Spawn, ServiceError::internal())
    })?;

    let captures = Arc::new(Mutex::new(Captures {
        stdout: BoundedTail::new(spec.output_limit_bytes),
        stderr: BoundedTail::new(spec.output_limit_bytes),
    }));
    let (progress_sender, mut progress_receiver) = mpsc::channel(PROGRESS_CHANNEL_CAPACITY);
    let stdout_task = tokio::spawn(drain_pipe(
        stdout,
        ProcessStream::Stdout,
        captures.clone(),
        progress_sender.clone(),
    ));
    let stderr_task = tokio::spawn(drain_pipe(
        stderr,
        ProcessStream::Stderr,
        captures.clone(),
        progress_sender,
    ));

    let started = Instant::now();
    let hard_deadline = started + spec.policy.hard_timeout;
    let mut last_progress = started;
    let mut cancellation = cancellation;
    let mut poll = time::interval(EXIT_POLL_INTERVAL);
    poll.set_missed_tick_behavior(time::MissedTickBehavior::Delay);

    let failure_kind = loop {
        let idle_deadline = last_progress + spec.policy.inactivity_timeout;
        tokio::select! {
            biased;
            _ = wait_for_cancellation(&mut cancellation) => break Some(ProcessFailureKind::Cancelled),
            Some(progress) = progress_receiver.recv() => {
                last_progress = Instant::now();
                if let Some(callback) = &spec.progress {
                    callback(super::ProcessProgress { stream: progress.stream, text: progress.text });
                }
            }
            _ = time::sleep_until(idle_deadline) => break Some(ProcessFailureKind::InactivityTimeout),
            _ = time::sleep_until(hard_deadline) => break Some(ProcessFailureKind::HardTimeout),
            _ = poll.tick() => {
                match child.try_wait() {
                    Ok(Some(status)) => {
                        finish_pipe_tasks(stdout_task, stderr_task).await;
                        let output = output_snapshot(&captures, status.code());
                        if status.success() {
                            return Ok(output);
                        }
                        return Err(ProcessFailure {
                            kind: ProcessFailureKind::Exit,
                            error: Box::new(ServiceError::new(
                                "process_failed",
                                "The process did not complete successfully.",
                                true,
                            )),
                            output: Some(output),
                        });
                    }
                    Ok(None) => {}
                    Err(_) => break Some(ProcessFailureKind::Termination),
                }
            }
        }
    };

    let kind = failure_kind.expect("supervisor loop exits only with a failure kind");
    let termination_result = terminate_process_tree(&mut child, spec.policy.cancel_grace).await;
    finish_pipe_tasks(stdout_task, stderr_task).await;
    let output = output_snapshot(&captures, termination_result.exit_code);
    if let Some(error) = termination_result.error {
        return Err(ProcessFailure {
            kind: ProcessFailureKind::Termination,
            error: Box::new(error),
            output: Some(output),
        });
    }
    let error = match kind {
        ProcessFailureKind::Cancelled => {
            ServiceError::new("cancelled", "The operation was cancelled.", false)
        }
        ProcessFailureKind::InactivityTimeout => ServiceError::new(
            "idle_timed_out",
            "The process stopped making progress and was stopped.",
            true,
        ),
        ProcessFailureKind::HardTimeout => ServiceError::new(
            "timed_out",
            "The process exceeded its maximum safe duration and was stopped.",
            true,
        ),
        ProcessFailureKind::Termination => ServiceError::new(
            "process_failed",
            "The process could not be monitored safely.",
            true,
        ),
        ProcessFailureKind::Spawn | ProcessFailureKind::Exit => unreachable!(),
    };
    Err(ProcessFailure {
        kind,
        error: Box::new(error),
        output: Some(output),
    })
}

async fn wait_for_cancellation(cancellation: &mut Option<OperationCancellation>) {
    match cancellation {
        Some(token) => token.cancelled().await,
        None => std::future::pending::<()>().await,
    }
}
