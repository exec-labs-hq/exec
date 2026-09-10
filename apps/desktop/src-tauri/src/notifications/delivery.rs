//! The one banner.
//!
//! Delivery is a courtesy, not a record. The inbox is already durable and
//! already on screen, so a banner that never appears costs somebody a glance at
//! the bell, never a fact. That is why nothing here can fail a pass, and why
//! rows are marked delivered in the same transaction that claims them: a crash
//! may lose a banner, and must never repeat one.
//!
//! Three rules keep it from becoming the thing people mute.
//!
//! - **One per pass, coalesced.** Fifty Runs settling produce one banner, not
//!   fifty. What people asked for.
//! - **A cooldown.** At most one banner per [`QUIET_PERIOD_MS`], however much
//!   happens in between. The badge carries the rest.
//! - **Not while somebody is here.** A focused window means the bell, Home, and
//!   the inbox are all already in front of them; interrupting a person to tell
//!   them something they can see is how an application becomes noise.

use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::Arc;

use tauri::{AppHandle, Emitter, Manager};

use crate::store::Store;

/// How long Exec stays quiet after speaking.
const QUIET_PERIOD_MS: i64 = 10 * 60 * 1000;

/// How recently Exec must have *learned* something for it to be worth a banner.
///
/// Not how recently it happened. Coming back after a fortnight, everything is
/// new to this computer at once, and none of it is worth a knock on the door -
/// that is what the inbox is for.
const NEWS_WINDOW_MS: i64 = 60 * 60 * 1000;

/// When Exec last showed a banner. Process-local on purpose: a restart is
/// allowed to speak once, and persisting this would only buy silence nobody
/// asked for.
static LAST_BANNER_MS: AtomicI64 = AtomicI64::new(0);

/// One delivery pass. Never fails: see the module documentation.
pub async fn pass(app: &AppHandle, store: &Arc<Store>, user_id: &str) -> Result<(), &'static str> {
    let now_ms = chrono::Utc::now().timestamp_millis();
    let claim_store = store.clone();
    let claim_user = user_id.to_string();
    let Ok(Ok(candidates)) = tauri::async_runtime::spawn_blocking(move || {
        claim_store.claim_notification_banners(&claim_user, NEWS_WINDOW_MS, now_ms)
    })
    .await
    else {
        return Err("notification_claim_failed");
    };

    // Pruning is unrelated to delivery and belongs on a pass that already runs;
    // it is bounded, and its failure is a table that stays large.
    let prune_store = store.clone();
    let prune_user = user_id.to_string();
    let _ =
        tauri::async_runtime::spawn_blocking(move || prune_store.prune_notifications(&prune_user))
            .await;

    if candidates.is_empty() {
        return Ok(());
    }
    // Something new exists, so every surface needs to know regardless of
    // whether a banner is appropriate.
    let _ = app.emit("exec://notifications-changed", ());

    if is_focused(app) {
        return Ok(());
    }
    let last = LAST_BANNER_MS.load(Ordering::Relaxed);
    if last != 0 && now_ms - last < QUIET_PERIOD_MS {
        return Ok(());
    }
    LAST_BANNER_MS.store(now_ms, Ordering::Relaxed);

    let (title, body) = match candidates.as_slice() {
        // One thing: name it, because a person can act on a name. The label is
        // the subject's own - a Loop's name, a plan's title - carried in params
        // by the producer. Never a reason sentence: those live in the interface,
        // in one place, and duplicating them here is how two surfaces drift.
        [only] => (
            label_of(&only.params).unwrap_or_else(|| "Exec".to_string()),
            "Needs your attention".to_string(),
        ),
        many => (
            "Exec".to_string(),
            format!("{} things need your attention", many.len()),
        ),
    };
    show(app, &title, &body);
    Ok(())
}

/// The subject's display name, if the producer supplied one.
fn label_of(params: &str) -> Option<String> {
    let value: serde_json::Value = serde_json::from_str(params).ok()?;
    let label = value.get("label")?.as_str()?.trim();
    if label.is_empty() {
        return None;
    }
    // Bounded, because this becomes an operating-system banner and a title is
    // one line either way.
    Some(label.chars().take(80).collect())
}

fn is_focused(app: &AppHandle) -> bool {
    app.get_webview_window("main")
        .and_then(|window| window.is_focused().ok())
        .unwrap_or(false)
}

fn show(app: &AppHandle, title: &str, body: &str) {
    use tauri_plugin_notification::NotificationExt;
    let _ = app.notification().builder().title(title).body(body).show();
}
