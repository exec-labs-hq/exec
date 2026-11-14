//! A detached, bounded ping owns cancellation cleanup before opening a session.
use super::super::super::*;
use super::super::connection_check_classify::{classify_human_connection_failure, timeout_check};
use super::cleanup::{ScopedPingSessionGuard, ScratchDirGuard};
use super::HarnessConnectionCheck;
use std::sync::atomic::{AtomicBool, Ordering};
const CONNECTION_PING_TIMEOUT: Duration = Duration::from_secs(25);
const CONNECTION_PING_PROMPT: &str = "Reply with OK.";

struct CancelOnDrop(Arc<AtomicBool>);
impl Drop for CancelOnDrop {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Release);
    }
}

pub(super) async fn run_live_ping(
    runtime: Arc<HarnessHostRuntime>,
    user_id: &str,
    harness_id: &str,
    display_name: &str,
    has_api_key: bool,
    started: Instant,
) -> Result<HarnessConnectionCheck, ServiceError> {
    let cancelled = Arc::new(AtomicBool::new(false));
    let _cancellation = CancelOnDrop(cancelled.clone());
    let (user, harness, name) = (
        user_id.to_owned(),
        harness_id.to_owned(),
        display_name.to_owned(),
    );
    // Dropping the caller's wait leaves this bounded owner alive to close its
    // session before deleting the directory, including an open completing late.
    let worker = tokio::spawn(async move {
        run_owned_ping(
            runtime,
            &user,
            &harness,
            &name,
            has_api_key,
            started,
            cancelled,
            Uuid::new_v4().to_string(),
        )
        .await
    });
    match tokio::time::timeout(CONNECTION_PING_TIMEOUT, worker).await {
        Ok(result) => result.map_err(|_| ServiceError::internal())?,
        Err(_) => Ok(timeout_check(
            harness_id,
            display_name,
            started.elapsed().as_millis() as u64,
        )),
    }
}

#[allow(clippy::too_many_arguments)]
async fn run_owned_ping(
    runtime: Arc<HarnessHostRuntime>,
    user_id: &str,
    harness_id: &str,
    display_name: &str,
    has_api_key: bool,
    started: Instant,
    cancelled: Arc<AtomicBool>,
    session_id: String,
) -> Result<HarnessConnectionCheck, ServiceError> {
    let scratch = ScratchDirGuard::create()?;
    let working_directory = scratch.0.to_string_lossy().into_owned();
    let owner_id = format!("settings-ping:{}", Uuid::new_v4());
    let mut session_guard = ScopedPingSessionGuard {
        runtime: runtime.clone(),
        user_id: user_id.to_owned(),
        session_id: session_id.clone(),
        armed: true,
        scratch: Some(scratch),
    };
    let mut watcher = None;
    let ready = match super::super::super::scoped_session_open::open_scoped_session_with_id(
        runtime.clone(),
        user_id.to_owned(),
        owner_id.clone(),
        owner_id.clone(),
        working_directory,
        harness_id.to_owned(),
        None,
        ScopedSessionKind::MemoryLesson,
        Some(&mut watcher),
        session_id.clone(),
    )
    .await
    {
        Ok(ready) => ready,
        Err(err) => {
            session_guard.close().await;
            return Ok(classify_human_connection_failure(
                harness_id,
                display_name,
                &err.code,
                &err.message,
                has_api_key,
                started.elapsed().as_millis() as u64,
            ));
        }
    };
    if cancelled.load(Ordering::Acquire) || started.elapsed() >= CONNECTION_PING_TIMEOUT {
        session_guard.close().await;
        return Ok(timeout_check(
            harness_id,
            display_name,
            started.elapsed().as_millis() as u64,
        ));
    }
    let active_model = ready
        .binding
        .model_id
        .as_ref()
        .and_then(|id| ready.models.iter().find(|entry| &entry.id == id));
    let model_used = ready.binding.model_id.as_ref().map(|id| {
        active_model
            .map(|entry| entry.display_name.clone())
            .unwrap_or_else(|| id.clone())
    });
    let ping_effort = active_model
        .filter(|entry| entry.efforts.iter().any(|effort| effort.id == "low"))
        .map(|_| "low".to_owned());

    let remaining = CONNECTION_PING_TIMEOUT
        .saturating_sub(started.elapsed())
        .max(Duration::from_secs(3));
    let turn_outcome = tokio::time::timeout(remaining, async {
        send_scoped_session_text_with_effort(
            runtime.clone(),
            user_id.to_owned(),
            &owner_id,
            &session_id,
            CONNECTION_PING_PROMPT.to_owned(),
            ping_effort,
        )
        .await?;
        let rx = watcher.as_mut().ok_or_else(ServiceError::internal)?;
        Ok::<Option<ScopedSessionSignal>, ServiceError>(rx.recv().await)
    })
    .await;

    let completed = matches!(
        turn_outcome,
        Ok(Ok(Some(ScopedSessionSignal::TurnCompleted)))
    );
    let valid_output = if completed {
        matches!(tokio::time::timeout(Duration::from_secs(3), read_scoped_session_output(runtime.clone(), user_id, &owner_id, &session_id)).await, Ok(Ok(text)) if !text.trim().is_empty())
    } else {
        false
    };
    let captured_failure = runtime.take_scoped_session_failure(&session_id);
    if !matches!(
        turn_outcome,
        Ok(Ok(Some(ScopedSessionSignal::TurnCompleted)))
    ) {
        interrupt_scoped_session(runtime.clone(), user_id, &session_id).await;
    }
    let closed = session_guard.close().await;
    let latency_ms = started.elapsed().as_millis() as u64;
    if !closed || (completed && !valid_output) {
        let mut check = classify_human_connection_failure(
            harness_id,
            display_name,
            "unavailable",
            "",
            has_api_key,
            latency_ms,
        );
        if !closed {
            check.headline = "Finishing the connection test".into();
            check.message = format!("Exec is still stopping the {display_name} connection test. Wait a moment, then try again.");
        }
        return Ok(check);
    }

    match turn_outcome {
        Ok(Ok(Some(ScopedSessionSignal::TurnCompleted))) => Ok(HarnessConnectionCheck {
            harness_id: harness_id.to_owned(),
            status: "ready",
            ok: true,
            headline: "Connected and ready".into(),
            message: format!(
                "{display_name} answered a live test request and is ready to handle coding tasks."
            ),
            suggested_action: None,
            model_used,
            latency_ms,
            checked_at_ms: chrono::Utc::now().timestamp_millis(),
        }),
        Ok(Ok(Some(ScopedSessionSignal::TurnFailed | ScopedSessionSignal::NeedsAttention)))
        | Ok(Ok(None)) => {
            let (raw_code, raw_msg) = captured_failure
                .map(|f| (format!("{:?}", f.code), f.message))
                .unwrap_or_else(|| ("unavailable".into(), String::new()));
            Ok(classify_human_connection_failure(
                harness_id,
                display_name,
                &raw_code,
                &raw_msg,
                has_api_key,
                latency_ms,
            ))
        }
        Ok(Err(err)) => Ok(classify_human_connection_failure(
            harness_id,
            display_name,
            &err.code,
            &err.message,
            has_api_key,
            latency_ms,
        )),
        Err(_) => Ok(timeout_check(harness_id, display_name, latency_ms)),
    }
}

#[cfg(test)]
#[path = "connection_check_ping_tests.rs"]
mod tests;
