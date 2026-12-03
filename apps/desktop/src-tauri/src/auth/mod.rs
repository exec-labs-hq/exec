mod account_deletion;
pub mod browser;
mod browser_assets;
mod callback_dispatch;
mod clear_policy;
mod client_cache;
mod client_commands;
mod client_file;
#[cfg(test)]
mod client_tests;
mod commands;
#[cfg(test)]
mod credential_tests;
mod fapi;
#[cfg(test)]
mod fapi_tests;
#[cfg(test)]
mod lifecycle_tests;
#[cfg(test)]
mod logout_pending_tests;
mod logout_request;
mod models;
#[cfg(test)]
mod receipt_tests;
mod refresh;
mod service;
pub mod session_clear;
pub mod session_sync;
#[cfg(test)]
mod session_tests;
mod transitions;
mod voice_publication;
pub mod window;
mod workspace_session;

pub use callback_dispatch::enqueue_browser_callback;
use chrono::Utc;
pub use client_commands::*;
pub use commands::*;
pub use fapi::*;
use models::ClerkSession;
pub use models::{ClerkSessionReceipt, NativeSession, PublicUser};
pub use refresh::ensure_or_request_refresh;
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock, RwLock};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::watch;
pub(crate) use workspace_session::{require_workspace_epoch, require_workspace_session};

/// Owns the shared Clerk client and in-memory API session for both webviews.
pub struct AuthService {
    session: RwLock<Option<ClerkSession>>,
    session_changed: watch::Sender<()>,
    pending_oauth_callback: RwLock<Option<String>>,
    oauth_epoch: AtomicU64,
    logout_pending: AtomicBool,
    client_tokens: client_cache::ClientTokenCache,
    clerk_fapi_host: RwLock<Option<String>>,
    transition_lock: Mutex<()>,
    transition_generation: AtomicU64,
}
