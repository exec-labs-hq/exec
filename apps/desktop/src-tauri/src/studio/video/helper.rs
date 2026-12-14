//! Supervised short-lived runner for `exec-media`.

use std::path::Path;
use std::process::Stdio;
use std::time::{Duration, Instant};

use exec_domain::operation::process::TrackedChildGroup;
use tokio::process::{Child, Command};
use tokio::sync::oneshot;

use super::helper_fs::{write_request_file, JobDirGuard};
use super::helper_io::{drain_stderr, read_stdout_ndjson, StdoutReadOutcome};
use super::helper_types::{acquire_light_permit, interpret_exit};
#[allow(unused_imports)]
pub use super::helper_types::{
    resolve_helper_binary, HelperConfig, HelperError, HelperMode, HelperProgress, HelperSuccess,
    HELPER_MINIMAL_PATH, LIGHT_HELPER_CONCURRENCY,
};
use super::job::cancel::{
    group_is_alive, reap_exited_group, send_signal_to_group, terminate_child_group,
    wait_for_leader_exit, CancelToken,
};
use super::job::state::{write_state_file, JobState, PersistedJobState};
use super::validate_job_id;

const PIPE_DRAIN_CAP: Duration = Duration::from_millis(500);
const DROP_REAP_CAP: Duration = Duration::from_millis(50);

struct RunningChild {
    child: Child,
    pid: u32,
    guard: Option<TrackedChildGroup>,
    reaped: bool,
}

impl Drop for RunningChild {
    fn drop(&mut self) {
        if !self.reaped {
            send_signal_to_group(self.pid, true);
            self.guard.take();
            let _ = self.child.start_kill();
            let deadline = Instant::now() + DROP_REAP_CAP;
            while Instant::now() < deadline {
                let reaped_leader = self.child.try_wait().is_ok_and(|s| s.is_some());
                if reaped_leader && !group_is_alive(self.pid) {
                    break;
                }
                std::thread::sleep(Duration::from_millis(2));
            }
        }
    }
}

pub async fn run_helper<F>(
    config: &HelperConfig,
    job_id: &str,
    mode: HelperMode,
    request: serde_json::Value,
    cancel: CancelToken,
    on_progress: F,
) -> Result<HelperSuccess, HelperError>
where
    F: FnMut(HelperProgress) + Send + 'static,
{
    if !validate_job_id(job_id) {
        return Err(HelperError::InvalidJobId);
    }
    if cancel.is_cancelled() {
        return Err(HelperError::Cancelled {
            stderr_tail: String::new(),
        });
    }
    // Declared before `run_helper_in_dir` so Drop kills any child group before removing the job directory.
    let job_dir = JobDirGuard::create(&config.app_data_dir, job_id)
        .map_err(|err| HelperError::Io(err.to_string()))?;
    run_helper_in_dir(
        config,
        job_id,
        &job_dir,
        "",
        mode,
        request,
        cancel,
        on_progress,
    )
    .await
}

#[allow(clippy::too_many_arguments)]
pub async fn run_helper_in_dir<F>(
    config: &HelperConfig,
    job_id: &str,
    job_dir: &JobDirGuard,
    step_tag: &str,
    mode: HelperMode,
    mut request: serde_json::Value,
    cancel: CancelToken,
    on_progress: F,
) -> Result<HelperSuccess, HelperError>
where
    F: FnMut(HelperProgress) + Send + 'static,
{
    if !validate_job_id(job_id) {
        return Err(HelperError::InvalidJobId);
    }
    if cancel.is_cancelled() {
        return Err(HelperError::Cancelled {
            stderr_tail: String::new(),
        });
    }
    let full_deadline = config
        .deadline_override
        .unwrap_or_else(|| mode.default_deadline());
    let (_light_permit, deadline) =
        acquire_light_permit(config, mode, &cancel, full_deadline).await?;
    if let Some(map) = request.as_object_mut() {
        map.entry("jobDir".to_owned()).or_insert_with(|| {
            serde_json::Value::String(job_dir.path().to_string_lossy().into_owned())
        });
    }
    let (request_path, result_path) = if step_tag.is_empty() {
        (job_dir.request_path(), job_dir.result_path())
    } else {
        (
            job_dir.path().join(format!("request-{step_tag}.json")),
            job_dir.path().join(format!("result-{step_tag}.json")),
        )
    };
    write_request_file(&request_path, &request).map_err(|err| HelperError::Io(err.to_string()))?;
    let initial_state = PersistedJobState::new(job_id.to_owned(), JobState::Preparing, None);
    let _ = write_state_file(job_dir.path(), &initial_state);

    let mut running = spawn_helper(config, mode, job_dir, &request_path, &result_path)?;
    let pid = running.pid;
    let active_state = match mode {
        HelperMode::Capture | HelperMode::Check => JobState::Capturing,
        _ => JobState::Encoding,
    };
    let running_state = PersistedJobState::new(job_id.to_owned(), active_state, Some(pid));
    let _ = write_state_file(job_dir.path(), &running_state);

    let stdout = running
        .child
        .stdout
        .take()
        .ok_or_else(|| HelperError::Io("missing stdout pipe".into()))?;
    let stderr = running
        .child
        .stderr
        .take()
        .ok_or_else(|| HelperError::Io("missing stderr pipe".into()))?;

    let line_cap = config.stdout_line_cap;
    let stderr_cap = config.stderr_tail_cap;
    let (limit_tx, mut limit_rx) = oneshot::channel::<usize>();
    let stdout_task = tokio::spawn(async move {
        let outcome = read_stdout_ndjson(stdout, line_cap, on_progress).await;
        if let StdoutReadOutcome::LineLimitExceeded { limit } = &outcome {
            let _ = limit_tx.send(*limit);
        }
        outcome
    });
    let stderr_task = tokio::spawn(drain_stderr(stderr, stderr_cap));

    enum StopReason {
        Exited(Option<i32>),
        Cancelled,
        Deadline,
        LineCap(usize),
    }

    let stop_reason = tokio::select! {
        () = wait_for_leader_exit(&mut running.child, pid) => {
            let code = reap_exited_group(&mut running.child, pid, &mut running.guard).await;
            running.reaped = true;
            StopReason::Exited(code)
        }
        () = cancel.cancelled() => {
            terminate_child_group(&mut running.child, pid, config.cancel_grace, &mut running.guard).await;
            running.reaped = true;
            StopReason::Cancelled
        }
        () = tokio::time::sleep(deadline) => {
            terminate_child_group(&mut running.child, pid, config.cancel_grace, &mut running.guard).await;
            running.reaped = true;
            StopReason::Deadline
        }
        Ok(limit) = &mut limit_rx => {
            terminate_child_group(&mut running.child, pid, config.cancel_grace, &mut running.guard).await;
            running.reaped = true;
            StopReason::LineCap(limit)
        }
    };

    let (stderr_tail, stderr_truncated) = finish_stderr(stderr_task).await;
    let stdout_outcome = finish_stdout(stdout_task).await;

    match stop_reason {
        StopReason::Cancelled => Err(HelperError::Cancelled { stderr_tail }),
        StopReason::Deadline => Err(HelperError::DeadlineExceeded {
            mode,
            deadline: full_deadline,
            stderr_tail,
        }),
        StopReason::LineCap(limit) => {
            Err(HelperError::StdoutLineLimitExceeded { limit, stderr_tail })
        }
        StopReason::Exited(exit_code) => {
            if let Some(StdoutReadOutcome::LineLimitExceeded { limit }) = stdout_outcome {
                return Err(HelperError::StdoutLineLimitExceeded { limit, stderr_tail });
            }
            interpret_exit(
                &result_path,
                exit_code,
                cancel.is_cancelled(),
                stderr_tail,
                stderr_truncated,
            )
        }
    }
}

fn spawn_helper(
    config: &HelperConfig,
    mode: HelperMode,
    job_dir: &JobDirGuard,
    request_path: &Path,
    result_path: &Path,
) -> Result<RunningChild, HelperError> {
    let mut command = Command::new(&config.executable);
    command
        .arg(mode.as_str())
        .arg("--request")
        .arg(request_path)
        .arg("--result")
        .arg(result_path)
        .current_dir(job_dir.path())
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .env_clear()
        .env("HOME", job_dir.home_dir())
        .env("TMPDIR", job_dir.path())
        .env("PATH", HELPER_MINIMAL_PATH);
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        command.as_std_mut().process_group(0);
    }
    let child = command
        .spawn()
        .map_err(|err| HelperError::Io(err.to_string()))?;
    let pid = child
        .id()
        .ok_or_else(|| HelperError::Io("spawned media process had no pid".into()))?;
    Ok(RunningChild {
        child,
        pid,
        guard: Some(config.process_registry.track_group(pid)),
        reaped: false,
    })
}

async fn finish_stderr(mut task: tokio::task::JoinHandle<(String, bool)>) -> (String, bool) {
    match tokio::time::timeout(PIPE_DRAIN_CAP, &mut task).await {
        Ok(Ok(result)) => result,
        _ => {
            task.abort();
            (String::new(), false)
        }
    }
}

async fn finish_stdout(
    mut task: tokio::task::JoinHandle<StdoutReadOutcome>,
) -> Option<StdoutReadOutcome> {
    match tokio::time::timeout(PIPE_DRAIN_CAP, &mut task).await {
        Ok(Ok(outcome)) => Some(outcome),
        _ => {
            task.abort();
            None
        }
    }
}

#[cfg(test)]
pub(crate) async fn acquire_heavy_test_slot() -> tokio::sync::OwnedSemaphorePermit {
    static SEM: std::sync::OnceLock<std::sync::Arc<tokio::sync::Semaphore>> =
        std::sync::OnceLock::new();
    SEM.get_or_init(|| std::sync::Arc::new(tokio::sync::Semaphore::new(1)))
        .clone()
        .acquire_owned()
        .await
        .expect("heavy media test semaphore closed")
}
