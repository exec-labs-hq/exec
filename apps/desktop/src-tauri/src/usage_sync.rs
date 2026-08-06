//! Bounded, idempotent drain from the local realtime usage outbox to Postgres.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use tauri::{AppHandle, Manager};

const BATCH_SIZE: i64 = 100;
const MAX_BATCHES_PER_DRAIN: usize = 10;
static RUNNING: AtomicBool = AtomicBool::new(false);
static PENDING: AtomicBool = AtomicBool::new(false);

pub fn schedule(app: AppHandle) {
    PENDING.store(true, Ordering::Release);
    if RUNNING
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        return;
    }
    tauri::async_runtime::spawn(run(app));
}

async fn run(app: AppHandle) {
    loop {
        PENDING.store(false, Ordering::Release);
        if let Err(error) = drain(&app).await {
            eprintln!("[usage] deferred usage synchronization: {error}");
        }
        if PENDING.load(Ordering::Acquire) {
            continue;
        }

        RUNNING.store(false, Ordering::Release);
        if !PENDING.load(Ordering::Acquire) {
            return;
        }
        // A request raced with the transition to idle. Either reclaim the
        // worker role or leave the newly spawned worker to handle it.
        if RUNNING
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_err()
        {
            return;
        }
    }
}

async fn drain(app: &AppHandle) -> Result<(), String> {
    let auth = app
        .try_state::<Arc<crate::auth::AuthService>>()
        .ok_or_else(|| "auth unavailable".to_string())?;
    let Some(session) = crate::auth::ensure_or_request_refresh(app, &auth, 30).await? else {
        return Ok(());
    };
    let store = app
        .try_state::<Arc<crate::store::Store>>()
        .ok_or_else(|| "store unavailable".to_string())?;

    for _ in 0..MAX_BATCHES_PER_DRAIN {
        let events = store.unsynced_usage_events(BATCH_SIZE)?;
        if events.is_empty() {
            return Ok(());
        }
        let count = events.len();
        let request_ids = events
            .iter()
            .map(|event| event.request_id.clone())
            .collect::<Vec<_>>();
        let response = client()?
            .post(usage_endpoint())
            .bearer_auth(&session.token)
            .json(&serde_json::json!({ "events": events }))
            .send()
            .await
            .map_err(|_| "API unavailable".to_string())?;
        if !response.status().is_success() {
            return Err(format!(
                "API returned status {}",
                response.status().as_u16()
            ));
        }
        let now = chrono::Utc::now().timestamp_millis();
        for request_id in request_ids {
            store.mark_usage_synced(&request_id, now)?;
        }
        if count < BATCH_SIZE as usize {
            return Ok(());
        }
    }
    Ok(())
}

fn client() -> Result<&'static reqwest::Client, String> {
    static CLIENT: OnceLock<Result<reqwest::Client, ()>> = OnceLock::new();
    CLIENT
        .get_or_init(|| {
            reqwest::Client::builder()
                .connect_timeout(Duration::from_secs(5))
                .timeout(Duration::from_secs(15))
                .pool_idle_timeout(Duration::from_secs(90))
                .pool_max_idle_per_host(4)
                .build()
                .map_err(|_| ())
        })
        .as_ref()
        .map_err(|_| "HTTP client unavailable".to_string())
}

fn usage_endpoint() -> String {
    let base =
        std::env::var("EXEC_API_BASE_URL").unwrap_or_else(|_| "http://127.0.0.1:8080".to_string());
    format!("{}/v1/usage/events", base.trim_end_matches('/'))
}
