//! From a sign-in on a page to a "Save password?" prompt in the toolbar.
//!
//! ```text
//!   helper script ──message──▶ on_page_message ──▶ PasswordTabs (stage)
//!   page moved on (load started, or form gone) ──▶ commit ──▶ worker thread:
//!        already saved and same? stop : keep offer + emit 'browser://<label>/password-offer'
//!   person answers in the toolbar ──▶ answer ──▶ Keychain + listing
//! ```
//!
//! The main-thread parts only move small values under an in-memory lock; the
//! Keychain comparison runs on a worker thread.

use std::sync::Arc;
use std::time::Instant;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};
use zeroize::Zeroizing;

use super::offers::{Captured, Offer};
use super::vault::{self, Known};
use crate::browser::profile::active::ActiveProfile;
use crate::browser::profile::BrowserProfile;
use crate::browser::BrowserState;

const MAX_FIELD_CHARS: usize = 1024;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
enum PageMessage {
    Credential { username: String, password: String },
    Identifier { username: String },
    Settled,
}

/// What the toolbar is told. Never includes the password.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PasswordOffer {
    pub id: String,
    pub origin: String,
    pub username: String,
    pub update: bool,
}

/// Handle one message from a tab's helper script, in a tab opened for profile
/// `profile_id`. `origin` is WebKit's, not the page's claim. Called on the
/// main thread.
pub(crate) fn on_page_message(
    app: &AppHandle,
    label: &str,
    profile_id: &str,
    origin: String,
    body: &str,
) {
    // Tab close runs on the main thread too, so this check cannot race it: a
    // late message never recreates state for a closed tab.
    if !tab_is_open(app, label) {
        return;
    }
    let Ok(message) = serde_json::from_str::<PageMessage>(body) else {
        return;
    };
    let Some(profile) = active_profile(app, profile_id) else {
        return;
    };
    let now = Instant::now();
    match message {
        PageMessage::Credential { username, password } => {
            let password = Zeroizing::new(password);
            if password.is_empty() || password.chars().count() > MAX_FIELD_CHARS {
                return;
            }
            let username = clean_username(&username);
            profile.passwords().capture(
                label,
                Captured {
                    origin,
                    username,
                    password,
                },
                now,
            );
        }
        PageMessage::Identifier { username } => {
            let username = clean_username(&username);
            if !username.is_empty() {
                profile.passwords().identifier(label, origin, username, now);
            }
        }
        PageMessage::Settled => commit(app, label, profile_id),
    }
}

/// The page moved on: offer a staged sign-in unless it is already saved.
pub(crate) fn commit(app: &AppHandle, label: &str, profile_id: &str) {
    let Some(profile) = active_profile(app, profile_id) else {
        return;
    };
    let Some(captured) = profile.passwords().commit(label, Instant::now()) else {
        return;
    };
    let Ok(store) = profile.store() else {
        return;
    };
    let app = app.clone();
    let label = label.to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        let update = match vault::known(
            &store,
            &captured.origin,
            &captured.username,
            &captured.password,
        ) {
            Ok(Known::New) => false,
            Ok(Known::Changed) => true,
            Ok(Known::Same) | Err(_) => return,
        };
        let offer = PasswordOffer {
            id: uuid::Uuid::new_v4().simple().to_string(),
            origin: captured.origin.clone(),
            username: captured.username.clone(),
            update,
        };
        // Kept by the profile it was seen in; shown only while that is in use.
        let kept = profile.passwords().set_offer(
            &label,
            Offer {
                id: offer.id.clone(),
                origin: captured.origin,
                username: captured.username,
                password: captured.password,
            },
        );
        let in_use = app
            .try_state::<BrowserProfile>()
            .is_some_and(|profiles| profiles.active_if(profile.id()).is_some());
        let current_account = app.state::<BrowserState>().account_live(&label);
        if kept && in_use && current_account {
            let _ = app.emit(&format!("browser://{label}/password-offer"), offer);
        }
    });
}

/// Profile `id`, if it is still the one in use.
fn active_profile(app: &AppHandle, id: &str) -> Option<Arc<ActiveProfile>> {
    app.try_state::<BrowserProfile>()?.active_if(id)
}

fn tab_is_open(app: &AppHandle, label: &str) -> bool {
    app.state::<BrowserState>()
        .tabs
        .lock()
        .map(|tabs| tabs.contains_key(label))
        .unwrap_or(false)
}

fn clean_username(username: &str) -> String {
    username.trim().chars().take(MAX_FIELD_CHARS).collect()
}
