//! Media lease table for `exec-studio://` audio and video playback (SL04).
//! Mints at most 128 concurrent leases, bound to `(webview_label, project_id, hash, local_epoch,
//! project_generation)`. Expiry after 60 s idle uses atomic timestamps with zero timers (R14, R17).
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, RwLock, Weak};
use std::time::{Duration, Instant};

use exec_domain::reliability::ServiceError;
use ring::rand::{SecureRandom, SystemRandom};
use tauri::http::StatusCode;

use super::{host::errors, manifest, popout, state::Project};

pub(crate) const MAX_LEASES: usize = 128;
pub(crate) const DEFAULT_IDLE_TTL: Duration = Duration::from_secs(60);
pub(crate) const LEASE_EXPIRES_IN_MS: u64 = 60_000;
const TOKEN_BYTES: usize = 32;

struct LeaseEntry {
    webview_label: String,
    project_id: String,
    hash: String,
    project: Weak<Project>,
    local_epoch: u64,
    account_epoch: u64,
    project_generation: u64,
    last_used_ns: AtomicU64,
    issued_seq: u64,
    revoked: AtomicBool,
}

pub(crate) struct VerifiedLease {
    pub(crate) project: Arc<Project>,
    pub(crate) local_epoch: u64,
    pub(crate) account_epoch: u64,
    pub(crate) project_generation: u64,
    entry: Arc<LeaseEntry>,
}

impl VerifiedLease {
    pub(crate) fn still_valid(&self, current_epoch: u64) -> bool {
        !self.entry.revoked.load(Ordering::Acquire)
            && self.local_epoch == current_epoch
            && self.project.grant.local_epoch == self.local_epoch
            && self.project.grant.account_epoch == self.account_epoch
            && self.project.generation.load(Ordering::Acquire) == self.project_generation
    }
}

pub(crate) struct MediaLeaseTable {
    entries: RwLock<HashMap<String, Arc<LeaseEntry>>>,
    next_seq: AtomicU64,
    idle_ttl_ns: u64,
    idle_ttl_ms: u64,
    clock: Arc<dyn Fn() -> Duration + Send + Sync>,
    rng: SystemRandom,
}

impl MediaLeaseTable {
    pub(crate) fn new() -> Arc<Self> {
        let base = Instant::now();
        Self::build(DEFAULT_IDLE_TTL, Arc::new(move || base.elapsed()))
    }

    #[cfg(test)]
    pub(crate) fn with_clock(
        idle_ttl: Duration,
        clock: Arc<dyn Fn() -> Duration + Send + Sync>,
    ) -> Arc<Self> {
        Self::build(idle_ttl, clock)
    }

    fn build(idle_ttl: Duration, clock: Arc<dyn Fn() -> Duration + Send + Sync>) -> Arc<Self> {
        Arc::new(Self {
            entries: RwLock::new(HashMap::with_capacity(MAX_LEASES)),
            next_seq: AtomicU64::new(1),
            idle_ttl_ns: u64::try_from(idle_ttl.as_nanos()).unwrap_or(u64::MAX),
            idle_ttl_ms: u64::try_from(idle_ttl.as_millis()).unwrap_or(LEASE_EXPIRES_IN_MS),
            clock,
            rng: SystemRandom::new(),
        })
    }

    fn now_ns(&self) -> u64 {
        u64::try_from((self.clock)().as_nanos()).unwrap_or(u64::MAX)
    }

    pub(crate) fn issue(
        &self,
        webview_label: &str,
        project: &Arc<Project>,
        hash: &str,
        current_epoch: u64,
    ) -> Result<(String, u64), ServiceError> {
        if !popout::is_studio_window(webview_label) {
            return Err(ServiceError::new(
                "forbidden",
                "This action is unavailable here.",
                false,
            ));
        }
        if !manifest::project_id(&project.id) || !manifest::sha1_hex(hash) {
            return Err(errors::invalid());
        }
        if project.grant.local_epoch != current_epoch {
            return Err(errors::unavailable());
        }
        let kind = project
            .media
            .lock()
            .map_err(|_| errors::unavailable())?
            .get(hash)
            .map(manifest::Media::resolved_kind)
            .ok_or_else(errors::invalid)?;
        if !matches!(
            kind,
            manifest::MediaKind::Video | manifest::MediaKind::Audio
        ) {
            return Err(errors::invalid());
        }

        let generation = project.generation.load(Ordering::Acquire);
        let now = self.now_ns();
        let mut entries = self.entries.write().map_err(|_| errors::unavailable())?;
        entries.retain(|_, existing| {
            let alive = entry_alive(existing, now, current_epoch, self.idle_ttl_ns);
            if !alive {
                existing.revoked.store(true, Ordering::Release);
            }
            alive
        });
        if let Some((existing_token, existing_entry)) = entries.iter().find(|(_, existing)| {
            existing.webview_label == webview_label
                && existing.project_id == project.id
                && existing.hash == hash
                && existing.local_epoch == project.grant.local_epoch
                && existing.account_epoch == project.grant.account_epoch
                && existing.project_generation == generation
                && existing
                    .project
                    .upgrade()
                    .is_some_and(|admitted| Arc::ptr_eq(&admitted, project))
        }) {
            existing_entry.last_used_ns.store(now, Ordering::Release);
            return Ok((existing_token.clone(), self.idle_ttl_ms));
        }

        let mut raw = [0_u8; TOKEN_BYTES];
        self.rng.fill(&mut raw).map_err(|_| errors::unavailable())?;
        let token: String = raw.iter().map(|b| format!("{b:02x}")).collect();
        let entry = Arc::new(LeaseEntry {
            webview_label: webview_label.to_owned(),
            project_id: project.id.clone(),
            hash: hash.to_owned(),
            project: Arc::downgrade(project),
            local_epoch: project.grant.local_epoch,
            account_epoch: project.grant.account_epoch,
            project_generation: generation,
            last_used_ns: AtomicU64::new(now),
            issued_seq: self.next_seq.fetch_add(1, Ordering::Relaxed),
            revoked: AtomicBool::new(false),
        });
        while entries.len() >= MAX_LEASES {
            let Some(oldest_key) = entries
                .iter()
                .min_by_key(|(_, c)| (c.last_used_ns.load(Ordering::Acquire), c.issued_seq))
                .map(|(k, _)| k.clone())
            else {
                break;
            };
            if let Some(evicted) = entries.remove(&oldest_key) {
                evicted.revoked.store(true, Ordering::Release);
            }
        }
        entries.insert(token.clone(), entry);
        Ok((token, self.idle_ttl_ms))
    }

    pub(crate) fn verify(
        &self,
        webview_label: &str,
        project_id: &str,
        hash: &str,
        token: &str,
        current_epoch: u64,
    ) -> Result<VerifiedLease, StatusCode> {
        if !popout::is_studio_window(webview_label) || !is_hex_token(token) {
            return Err(StatusCode::FORBIDDEN);
        }
        let entry = self
            .entries
            .read()
            .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?
            .get(token)
            .cloned()
            .ok_or(StatusCode::FORBIDDEN)?;
        if entry.revoked.load(Ordering::Acquire)
            || entry.webview_label != webview_label
            || entry.project_id != project_id
            || entry.hash != hash
            || entry.local_epoch != current_epoch
        {
            return Err(StatusCode::FORBIDDEN);
        }
        let project = entry.project.upgrade().ok_or(StatusCode::FORBIDDEN)?;
        if project.grant.local_epoch != entry.local_epoch
            || project.grant.account_epoch != entry.account_epoch
            || project.generation.load(Ordering::Acquire) != entry.project_generation
        {
            return Err(StatusCode::FORBIDDEN);
        }
        let now = self.now_ns();
        if now.saturating_sub(entry.last_used_ns.load(Ordering::Acquire)) >= self.idle_ttl_ns {
            entry.revoked.store(true, Ordering::Release);
            if let Ok(mut entries) = self.entries.write() {
                if entries
                    .get(token)
                    .is_some_and(|cur| Arc::ptr_eq(cur, &entry))
                {
                    entries.remove(token);
                }
            }
            return Err(StatusCode::FORBIDDEN);
        }
        entry.last_used_ns.store(now, Ordering::Release);
        Ok(VerifiedLease {
            project,
            local_epoch: entry.local_epoch,
            account_epoch: entry.account_epoch,
            project_generation: entry.project_generation,
            entry,
        })
    }

    pub(crate) fn revoke_project(&self, project_id: &str) {
        if let Ok(mut entries) = self.entries.write() {
            entries.retain(|_, entry| {
                let remove = entry.project_id == project_id;
                if remove {
                    entry.revoked.store(true, Ordering::Release);
                }
                !remove
            });
        }
    }

    pub(crate) fn revoke_all(&self) {
        if let Ok(mut entries) = self.entries.write() {
            for (_, entry) in entries.drain() {
                entry.revoked.store(true, Ordering::Release);
            }
        }
    }

    #[cfg(test)]
    pub(crate) fn active_count(&self) -> usize {
        self.entries
            .read()
            .map(|m| {
                m.values()
                    .filter(|e| !e.revoked.load(Ordering::Acquire))
                    .count()
            })
            .unwrap_or(0)
    }
}

fn entry_alive(entry: &LeaseEntry, now_ns: u64, current_epoch: u64, idle_ttl_ns: u64) -> bool {
    !entry.revoked.load(Ordering::Acquire)
        && entry.local_epoch == current_epoch
        && now_ns.saturating_sub(entry.last_used_ns.load(Ordering::Acquire)) < idle_ttl_ns
        && entry.project.upgrade().is_some_and(|project| {
            project.grant.local_epoch == entry.local_epoch
                && project.grant.account_epoch == entry.account_epoch
                && project.generation.load(Ordering::Acquire) == entry.project_generation
        })
}

pub(crate) fn is_hex_token(token: &str) -> bool {
    token.len() == TOKEN_BYTES * 2
        && token
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

#[cfg(test)]
#[path = "media_lease_tests.rs"]
mod tests;
