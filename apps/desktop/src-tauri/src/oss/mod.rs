//! Open-source mode (`EXEC_OSS_MODE`) state, provider key store, and IPC commands.
//!
//! Commercial mode (`EXEC_OSS_MODE` unset, empty, `"0"`, or `"false"`) leaves every existing
//! Clerk, cloud API, voice, dictation, and telemetry path unchanged.

pub mod api_sync;
pub mod commands;
pub mod env_file;
mod mode;
mod provider_availability;
mod session_refresh;
pub mod store;
pub mod sync_retry;
pub mod telemetry;
pub mod token;

#[cfg(test)]
mod guard_tests;
#[cfg(test)]
mod hardening_tests;
#[cfg(test)]
mod provider_availability_tests;
#[cfg(test)]
mod sync_rebind_tests;
#[cfg(test)]
mod sync_test_support;
#[cfg(test)]
mod sync_tests;
#[cfg(test)]
mod tests;

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, PoisonError};

use crate::reliability::ServiceError;
pub(crate) use commands::{
    dictation_readiness, emit_voice_not_configured, generation_not_configured_for_kind,
    is_gemini_unconfigured, is_openrouter_unconfigured, notify_voice_not_configured,
};
#[cfg(test)]
pub use mode::parse_oss_mode;
#[cfg(test)]
pub(crate) use mode::with_test_oss_mode;
pub use mode::{is_oss_mode, masked_hint};
pub(crate) use provider_availability::DictationReadiness;
use provider_availability::{ProviderAvailability, INITIAL_PROVIDER_REVISION};
use serde::{Deserialize, Serialize};
pub(crate) use session_refresh::refresh_session_if_rotated;
use store::{OssProvidersPatch, OssProvidersRecord, PatchTransition};

pub const OSS_LOCAL_USER_ID: &str = "user_osslocal";
pub const OSS_LOCAL_DISPLAY_NAME: &str = "Local workspace";
pub const OSS_TOKEN_EXPIRES_AT: i64 = 4_102_444_800;

pub const EV_OSS_PROVIDERS_CHANGED: &str = "oss:providers_changed";
pub const EV_OSS_OPEN_SETTINGS: &str = "oss:open_settings";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum OssProviderSource {
    Saved,
    Env,
    None,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OssProviderFieldStatus {
    pub configured: bool,
    pub masked_hint: Option<String>,
    pub source: OssProviderSource,
}

impl OssProviderFieldStatus {
    pub const fn unconfigured() -> Self {
        Self {
            configured: false,
            masked_hint: None,
            source: OssProviderSource::None,
        }
    }
    fn from_resolved(secret: Option<&str>, source: OssProviderSource) -> Self {
        match secret {
            Some(val) => Self {
                configured: true,
                masked_hint: Some(masked_hint(val)),
                source,
            },
            None => Self::unconfigured(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OssProvidersStatus {
    pub oss_mode: bool,
    pub revision: u64,
    /// A change to the key dictation uses is saved but the local API has not confirmed it yet.
    /// Dictation waits until it does. Flips to false without a new revision.
    pub dictation_syncing: bool,
    pub gemini: OssProviderFieldStatus,
    pub openrouter: OssProviderFieldStatus,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedOssKeys {
    pub gemini: Option<String>,
    pub openrouter: Option<String>,
}

pub(crate) struct PatchOutcome {
    pub status: OssProvidersStatus,
    pub gemini_availability_changed: bool,
    pub dictation_credential_changed: bool,
}

/// Lock order: `sync_gate` (async, outermost, held across a push) before `record` (std, never held
/// across an `.await`). `apply_patch` takes only `record`, so a save never waits on a slow push.
pub struct OssState {
    data_root: PathBuf,
    token_path: PathBuf,
    token_cache: token::CachedToken,
    endpoint_override: Option<PathBuf>,
    revision: AtomicU64,
    sync_gate: tokio::sync::Mutex<()>,
    oss_mode: bool,
    startup_gemini: Option<String>,
    startup_openrouter: Option<String>,
    record: Mutex<OssProvidersRecord>,
    availability: ProviderAvailability,
}

impl OssState {
    pub fn open(data_root: &Path) -> Arc<Self> {
        Self::open_with_env(data_root, is_oss_mode(), |name| std::env::var(name).ok())
    }

    pub fn open_with_env(
        data_root: &Path,
        oss_mode: bool,
        var: impl Fn(&str) -> Option<String>,
    ) -> Arc<Self> {
        let startup_gemini = oss_mode.then(|| store::resolve_gemini_env(&var)).flatten();
        let startup_openrouter = oss_mode
            .then(|| store::resolve_openrouter_env(&var))
            .flatten();
        let record = if oss_mode {
            store::load(&data_root.join(store::FILE_NAME))
        } else {
            OssProvidersRecord::default()
        };
        let (gemini_val, _) =
            store::resolve_entry(record.gemini.as_ref(), startup_gemini.as_deref());
        let (openrouter_val, _) =
            store::resolve_entry(record.openrouter.as_ref(), startup_openrouter.as_deref());
        let token_path = token::path_for(
            data_root,
            var(token::ENV_FILE)
                .map(std::ffi::OsString::from)
                .as_deref(),
        );
        let endpoint_override =
            var(exec_domain::cloud_api::oss_endpoint::ENV_OSS_API_ENDPOINT_FILE)
                .filter(|v| !v.trim().is_empty())
                .map(PathBuf::from);
        let token_cache = token::CachedToken::default();
        if oss_mode {
            if let Err(error) = token_cache.load_or_create(&token_path) {
                tracing::error!(target: "oss", kind = ?error.kind(), "could not prepare the local credential");
            }
        }
        Arc::new(Self {
            data_root: data_root.to_path_buf(),
            token_path,
            token_cache,
            endpoint_override,
            revision: AtomicU64::new(INITIAL_PROVIDER_REVISION),
            sync_gate: tokio::sync::Mutex::new(()),
            oss_mode,
            startup_gemini,
            startup_openrouter,
            record: Mutex::new(record),
            availability: ProviderAvailability::new(gemini_val.is_some(), openrouter_val.is_some()),
        })
    }

    pub fn is_oss_mode(&self) -> bool {
        self.oss_mode
    }

    /// Returns the validated `0600` local credential, reloading automatically when rotated on disk.
    pub fn local_token(&self) -> Option<String> {
        self.oss_mode
            .then(|| self.token_cache.load_or_create(&self.token_path).ok())
            .flatten()
    }

    pub(crate) fn dynamic_endpoint_url(&self) -> Option<String> {
        let path = self.endpoint_override.clone().or_else(|| {
            exec_domain::cloud_api::oss_endpoint::resolve_endpoint_file_path(Some(&self.data_root))
        })?;
        exec_domain::cloud_api::oss_endpoint::read_validated_endpoint_url(&path)
            .map(|u| u.as_str().trim_end_matches('/').to_owned())
    }
    pub(crate) fn revision(&self) -> u64 {
        self.revision.load(Ordering::Acquire)
    }

    pub(crate) fn sync_gate(&self) -> &tokio::sync::Mutex<()> {
        &self.sync_gate
    }

    pub fn status(&self) -> OssProvidersStatus {
        if !self.oss_mode {
            return OssProvidersStatus {
                oss_mode: false,
                revision: 0,
                dictation_syncing: false,
                gemini: OssProviderFieldStatus::unconfigured(),
                openrouter: OssProviderFieldStatus::unconfigured(),
            };
        }
        let guard = self.record.lock().unwrap_or_else(PoisonError::into_inner);
        self.status_for_record(&guard, self.revision())
    }

    pub(crate) fn apply_patch(
        &self,
        patch: OssProvidersPatch,
    ) -> Result<PatchOutcome, ServiceError> {
        let gemini_tx = store::parse_patch_field(&patch.gemini_api_key)?;
        let openrouter_tx = store::parse_patch_field(&patch.openrouter_api_key)?;
        let mut guard = self.record.lock().unwrap_or_else(PoisonError::into_inner);
        let previous = self.resolved_for_record(&guard);
        let mut next = guard.clone();
        if let PatchTransition::Update(state) = gemini_tx {
            next.gemini = Some(state);
        }
        if let PatchTransition::Update(state) = openrouter_tx {
            next.openrouter = Some(state);
        }
        store::save(&self.data_root.join(store::FILE_NAME), &next).map_err(|_| {
            ServiceError::new(
                "storage_unavailable",
                "Exec could not save your provider keys. Check disk space and try again.",
                true,
            )
        })?;
        let resolved = self.resolved_for_record(&next);
        env_file::sync_configured_env_file(
            self.oss_mode,
            resolved.gemini.as_deref(),
            resolved.openrouter.as_deref(),
        );
        let dictation_credential_changed =
            previous.dictation_credential() != resolved.dictation_credential();
        let revision = self.revision().wrapping_add(1);
        self.availability
            .update(&resolved, dictation_credential_changed.then_some(revision));
        let status = self.status_for_record(&next, revision);
        *guard = next;
        self.revision.store(revision, Ordering::Release);
        Ok(PatchOutcome {
            status,
            gemini_availability_changed: previous.gemini.is_some() != resolved.gemini.is_some(),
            dictation_credential_changed,
        })
    }

    fn status_for_record(&self, record: &OssProvidersRecord, revision: u64) -> OssProvidersStatus {
        let (g_val, g_src) =
            store::resolve_entry(record.gemini.as_ref(), self.startup_gemini.as_deref());
        let (o_val, o_src) = store::resolve_entry(
            record.openrouter.as_ref(),
            self.startup_openrouter.as_deref(),
        );
        OssProvidersStatus {
            oss_mode: self.oss_mode,
            revision,
            dictation_syncing: self.availability.dictation_sync_pending(),
            gemini: OssProviderFieldStatus::from_resolved(g_val.as_deref(), g_src),
            openrouter: OssProviderFieldStatus::from_resolved(o_val.as_deref(), o_src),
        }
    }

    fn resolved_for_record(&self, record: &OssProvidersRecord) -> ResolvedOssKeys {
        let (gemini, _) =
            store::resolve_entry(record.gemini.as_ref(), self.startup_gemini.as_deref());
        let (openrouter, _) = store::resolve_entry(
            record.openrouter.as_ref(),
            self.startup_openrouter.as_deref(),
        );
        ResolvedOssKeys { gemini, openrouter }
    }
}
