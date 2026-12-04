//! Lock-free provider admission for macOS key callbacks while provider saves run on a worker.

use std::sync::atomic::{AtomicU64, Ordering};

use super::ResolvedOssKeys;

const GEMINI: u64 = 1 << 0;
const OPENROUTER: u64 = 1 << 1;
const PENDING_SYNC: u64 = 1 << 2;
const PROVIDERS: u64 = GEMINI | OPENROUTER;
const REVISION_SHIFT: u32 = 3;
pub(super) const INITIAL_PROVIDER_REVISION: u64 = 1;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum DictationReadiness {
    Ready(u64),
    Unconfigured,
    Syncing,
}

#[derive(PartialEq, Eq)]
pub(super) enum DictationCredential<'a> {
    Gemini(&'a str),
    OpenRouter(&'a str),
}

impl ResolvedOssKeys {
    pub(super) fn dictation_credential(&self) -> Option<DictationCredential<'_>> {
        self.gemini
            .as_deref()
            .map(DictationCredential::Gemini)
            .or_else(|| {
                self.openrouter
                    .as_deref()
                    .map(DictationCredential::OpenRouter)
            })
    }
}

// One atomic publishes configured providers, pending sync, and the effective dictation
// revision together, so a key callback cannot observe a partial provider change.
pub(super) struct ProviderAvailability(AtomicU64);

impl ProviderAvailability {
    pub(super) fn new(gemini: bool, openrouter: bool) -> Self {
        // The local API can outlive this window, so even the restored keys need its
        // acknowledgement before we send audio to whichever route it currently holds.
        let configured = Self::mask(gemini, openrouter);
        let route = if configured == 0 {
            0
        } else {
            (INITIAL_PROVIDER_REVISION << REVISION_SHIFT) | PENDING_SYNC
        };
        Self(AtomicU64::new(route | configured))
    }

    fn mask(gemini: bool, openrouter: bool) -> u64 {
        (u64::from(gemini) * GEMINI) | (u64::from(openrouter) * OPENROUTER)
    }

    pub(super) fn update(&self, keys: &ResolvedOssKeys, dictation_revision: Option<u64>) {
        let configured = Self::mask(keys.gemini.is_some(), keys.openrouter.is_some());
        if let Some(revision) = dictation_revision {
            self.0.store(
                (revision << REVISION_SHIFT) | PENDING_SYNC | configured,
                Ordering::Release,
            );
        } else {
            // A different provider may change during a pending sync. Preserve its receipt.
            let _ = self
                .0
                .try_update(Ordering::AcqRel, Ordering::Acquire, |state| {
                    Some((state & !PROVIDERS) | configured)
                });
        }
    }

    pub(super) fn gemini_configured(&self) -> bool {
        self.0.load(Ordering::Acquire) & GEMINI != 0
    }

    pub(super) fn openrouter_configured(&self) -> bool {
        self.0.load(Ordering::Acquire) & OPENROUTER != 0
    }

    pub(super) fn dictation_readiness(&self) -> DictationReadiness {
        let state = self.0.load(Ordering::Acquire);
        if state & PROVIDERS == 0 {
            DictationReadiness::Unconfigured
        } else if state & PENDING_SYNC != 0 {
            DictationReadiness::Syncing
        } else {
            DictationReadiness::Ready(state >> REVISION_SHIFT)
        }
    }

    pub(super) fn dictation_sync_pending(&self) -> bool {
        self.0.load(Ordering::Acquire) & PENDING_SYNC != 0
    }

    pub(super) fn acknowledge_dictation_sync(&self, revision: u64) {
        let _ = self
            .0
            .try_update(Ordering::AcqRel, Ordering::Acquire, |state| {
                (state & PENDING_SYNC != 0 && (state >> REVISION_SHIFT) <= revision)
                    .then_some(state & !PENDING_SYNC)
            });
    }
}
