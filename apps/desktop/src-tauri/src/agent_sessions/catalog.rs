//! Per-repository snapshots, built by merging Exec's own conversations with the
//! provider index.
//!
//! ## The merge is the product
//!
//! A row is a unit of work, not a file. One Exec conversation that switched
//! from Codex to Claude Code has two provider sessions underneath it, and
//! showing it twice - once per file, with two provider-authored titles - would
//! shred the person's own history into implementation artefacts. So rows are
//! joined on `(harness id, resume locator)`, which is a fact Exec already
//! records durably in `conversations.native_session_id`, and the Exec
//! conversation wins the join. Most providers use their session id as that
//! locator. Pi resumes by session-file path, so its transcript UUID remains
//! separate from the locator used for this join.
//!
//! That join is also what keeps this surface honest when a provider is missing.
//! An Exec conversation is listed because Exec owns it: no scan, no adapter, no
//! readable session file, and no surviving working copy is required. Replacing
//! the Conversations list with a projection that could lose those rows would
//! have been a data regression dressed as a feature.
//!
//! ## Why nothing here refreshes on a timer
//!
//! A snapshot is replaced only by an explicit refresh. Paging cursors are bound
//! to a generation, so a background rebuild would invalidate the cursor of
//! somebody who is mid-scroll and bounce them to the top of the list. The
//! renderer decides when a snapshot is old enough to refresh, and it does that
//! while the list is idle.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use super::index::{ProviderOutcome, ProviderReport, SessionIndex};
use super::integrations::{
    canonical_id, integration_id_for_harness, EnabledIntegration, SessionSourceKind,
};
use super::providers::{adapters, ResumeContract, SessionSourceAdapter};
use super::repository_match::fingerprint;
use super::types::{
    AgentExperience, AgentSessionCatalogPage, AgentSessionReason, AgentSessionSummary, CatalogRow,
    CatalogStatus, CoverageState, IntegrationCoverage, RepositoryIdentity, ResumeAvailability,
    RowOrigin, DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE, MAX_ROWS_PER_SNAPSHOT, MAX_SNAPSHOTS,
    PROVIDER_DEADLINE_MS,
};

/// One durable Exec conversation, as the catalog needs it.
///
/// Read from Exec's own store. This is not a mirror of provider metadata: every
/// field here is something Exec wrote about a conversation it owns.
#[derive(Debug, Clone)]
pub struct ExecConversationRow {
    pub conversation_id: String,
    pub thread_id: String,
    pub title: String,
    pub harness_id: String,
    pub native_session_id: Option<String>,
    pub updated_at: i64,
}

/// One worktree Exec owns in the active repository family.
#[derive(Debug, Clone)]
pub struct ThreadRef {
    pub thread_id: String,
    pub worktree_path: PathBuf,
}

/// The scope a snapshot belongs to.
///
/// The user is half of the key, not context. Keying snapshots by repository
/// alone meant that after an account switch the next reader could be served
/// rows, titles, and continuation sources belonging to the previous account,
/// because the repository id is the same string for both. Authorization is not
/// something a cache may inherit from whoever filled it.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct SnapshotKey {
    pub user_id: String,
    pub repository_id: String,
}

/// Everything a refresh needs that this module must not read for itself.
///
/// Keeping the store, the window, and every query out of here is what makes the
/// merge and the budgets testable without a database.
pub struct RefreshContext {
    pub key: SnapshotKey,
    pub identity: RepositoryIdentity,
    pub home: PathBuf,
    /// The ordered Settings-derived scope. No scanner infers enablement itself.
    pub enabled_integrations: Vec<EnabledIntegration>,
    pub active_thread_id: Option<String>,
    pub threads: Vec<ThreadRef>,
    pub conversations: Vec<ExecConversationRow>,
    /// True when the store had more conversations than the snapshot may hold.
    pub conversations_truncated: bool,
    /// Curated Terminal agent ids that can actually be launched right now.
    pub launchable_terminal_agents: Vec<String>,
    /// Managed providers whose vendor-native session UI can be resumed in a
    /// central terminal. This keeps a dead Resume action out of the rail.
    pub launchable_managed_resume_providers: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct Snapshot {
    pub key: SnapshotKey,
    pub generation: u64,
    pub built_at: i64,
    /// Monotonic build time, used to decide whether a waiting caller's request
    /// was already satisfied. Wall-clock time cannot answer that question.
    built_at_instant: Instant,
    pub status: CatalogStatus,
    pub reason: Option<AgentSessionReason>,
    pub rows: Vec<CatalogRow>,
    pub coverage: Vec<IntegrationCoverage>,
    /// The Settings-derived set used to build this snapshot. Kept native-only
    /// so a later Settings edit cannot leave rows or coverage from an old set
    /// visible until a time-based refresh happens.
    enabled_integrations: Vec<EnabledIntegration>,
    /// Opaque token to row index. The only way a renderer id becomes a row.
    tokens: HashMap<String, usize>,
}

impl Snapshot {
    pub fn row(&self, token: &str) -> Option<&CatalogRow> {
        self.tokens
            .get(token)
            .and_then(|index| self.rows.get(*index))
    }

    pub fn matches_enabled_integrations(&self, integrations: &[EnabledIntegration]) -> bool {
        self.enabled_integrations == integrations
    }
}

/// The catalog service. Held as Tauri managed state.
///
/// Every method is blocking and is called from a bounded worker. None of them
/// may run on the UI main thread.
pub struct AgentSessionCatalog {
    index: SessionIndex,
    /// Most recently used last. Bounded by `MAX_SNAPSHOTS`.
    snapshots: Mutex<Vec<Arc<Snapshot>>>,
    generation: AtomicU64,
    /// One refresh per scope. A caller that arrives while a refresh is running
    /// waits for it and then uses its result, rather than repeating the same
    /// walk of the same directories immediately afterwards.
    refresh_locks: Mutex<HashMap<SnapshotKey, Arc<Mutex<()>>>>,
}

impl AgentSessionCatalog {
    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            index: SessionIndex::new(),
            snapshots: Mutex::new(Vec::new()),
            generation: AtomicU64::new(1),
            refresh_locks: Mutex::new(HashMap::new()),
        })
    }

    /// The current snapshot for one scope, if one has been built.
    pub fn snapshot(&self, key: &SnapshotKey) -> Option<Arc<Snapshot>> {
        let snapshots = self.snapshots.lock().ok()?;
        snapshots
            .iter()
            .find(|snapshot| &snapshot.key == key)
            .cloned()
    }

    /// Find a row by token across any cached snapshot belonging to this user.
    ///
    /// This prevents a scope mismatch (e.g. an "All Projects" token looked up
    /// under a specific repository, or vice versa) from falsely failing when
    /// the session was already admitted and cached for the same authenticated user.
    pub fn find_row_for_user(
        &self,
        user_id: &str,
        token: &str,
    ) -> Option<(Arc<Snapshot>, CatalogRow)> {
        let snapshots = self.snapshots.lock().ok()?;
        for snapshot in snapshots.iter().rev() {
            if snapshot.key.user_id == user_id {
                if let Some(row) = snapshot.row(token) {
                    return Some((snapshot.clone(), row.clone()));
                }
            }
        }
        None
    }

    /// Drop everything belonging to one account.
    ///
    /// Called when the signed-in user changes. Tokens, rows, and the private
    /// paths behind them stop existing at that moment rather than waiting to
    /// age out of an eight-entry cache.
    pub fn forget_user(&self, user_id: &str) {
        if let Ok(mut snapshots) = self.snapshots.lock() {
            snapshots.retain(|snapshot| snapshot.key.user_id != user_id);
        }
        if let Ok(mut locks) = self.refresh_locks.lock() {
            locks.retain(|key, _| key.user_id != user_id);
        }
    }

    /// Rebuild one scope's snapshot, or adopt the result of a refresh that was
    /// already running.
    ///
    /// **Blocking.**
    ///
    /// The second caller genuinely joins. An earlier version only serialized:
    /// it waited for the lock and then walked every provider directory again,
    /// which turned two clicks on Refresh into two full scans back to back. The
    /// arrival time is recorded before the wait, so after acquiring the lock a
    /// snapshot published *during* the wait is known to be fresher than this
    /// request and is adopted as-is.
    pub fn refresh(&self, context: RefreshContext) -> Arc<Snapshot> {
        let arrived_at = Instant::now();
        let lock = self.refresh_lock(&context.key);
        // A poisoned refresh lock must not make the surface permanently
        // unusable: the guard's contents are `()`, so recovering it loses
        // nothing that could be half-written.
        let _guard = lock.lock().unwrap_or_else(|error| error.into_inner());

        if let Some(existing) = self.snapshot(&context.key) {
            // A waiter may have resolved Settings after the refresh it joined
            // began. It may adopt that work only when the resulting snapshot
            // was built for the same enabled set; otherwise it must rebuild so
            // a just-disabled integration cannot briefly reappear.
            if existing.built_at_instant >= arrived_at
                && existing.matches_enabled_integrations(&context.enabled_integrations)
            {
                return existing;
            }
        }

        let started = Instant::now();
        // Every enabled integration starts before we wait for any one of them.
        // This prevents a slow earlier reader from starving a later integration.
        // Each reader also receives its own short deadline, so the refresh has a
        // bounded latency even when one provider's local files are pathological.
        let reports = std::thread::scope(|scope| {
            let mut workers = Vec::new();
            // Unsupported integrations are visible through coverage, but have
            // no reviewed local-history reader. Skipping them here keeps the
            // worker count bounded by the compiled source set even when a
            // person has many custom terminal agents.
            for integration in context.enabled_integrations.iter().filter(|integration| {
                !matches!(integration.session_source, SessionSourceKind::Unsupported)
            }) {
                let index = &self.index;
                let home = &context.home;
                let integration = integration.clone();
                let deadline =
                    started + std::time::Duration::from_millis(PROVIDER_DEADLINE_MS as u64);
                workers.push(
                    scope.spawn(move || index.refresh_integration(&integration, home, deadline)),
                );
            }
            workers
                .into_iter()
                .filter_map(|worker| worker.join().ok().flatten())
                .collect::<Vec<_>>()
        });

        let snapshot = Arc::new(self.build(context, &reports));
        record_refresh(&reports, &snapshot, started.elapsed().as_millis());
        self.publish(snapshot.clone());
        snapshot
    }

    fn refresh_lock(&self, key: &SnapshotKey) -> Arc<Mutex<()>> {
        let mut locks = self
            .refresh_locks
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        // Bounded by the same policy as snapshots: a machine cannot accumulate
        // one lock per repository it has ever opened. A lock somebody is still
        // holding or waiting on is never dropped.
        if locks.len() > MAX_SNAPSHOTS * 4 {
            locks.retain(|entry, lock| entry == key || Arc::strong_count(lock) > 1);
        }
        locks
            .entry(key.clone())
            .or_insert_with(|| Arc::new(Mutex::new(())))
            .clone()
    }

    /// Assemble the rows. Pure over its inputs and the index.
    fn build(&self, context: RefreshContext, reports: &[ProviderReport]) -> Snapshot {
        let generation = self.generation.fetch_add(1, Ordering::SeqCst);
        let stale_providers: HashSet<&str> = reports
            .iter()
            .filter(|report| matches!(report.outcome, ProviderOutcome::Failed(_)))
            .map(|report| canonical_id(report.provider_id))
            .collect();

        // Worktree identity is resolved once here, not once per row.
        let threads: Vec<(ThreadRef, Option<(u64, u64)>)> = context
            .threads
            .iter()
            .map(|thread| {
                let identity =
                    fingerprint(&thread.worktree_path).map(|print| (print.device, print.inode));
                (thread.clone(), identity)
            })
            .collect();
        let active_worktree = context
            .active_thread_id
            .as_deref()
            .and_then(|active| {
                threads
                    .iter()
                    .find(|(thread, _)| thread.thread_id == active)
            })
            .and_then(|(_, identity)| *identity);

        let enabled_ids: HashSet<&str> = context
            .enabled_integrations
            .iter()
            .map(|integration| integration.id.as_str())
            .collect();
        let mut provider_entries: HashMap<(String, String), super::index::IndexEntry> =
            HashMap::new();
        let indexed_rows = if context.key.repository_id == "all" {
            self.index.rows_all()
        } else {
            self.index.rows_for(context.identity)
        };
        for entry in indexed_rows {
            if !enabled_ids.contains(canonical_id(entry.provider_id)) {
                continue;
            }
            provider_entries.insert(
                (
                    canonical_id(entry.provider_id).to_string(),
                    entry.resume_locator.clone(),
                ),
                entry,
            );
        }

        let mut rows: Vec<CatalogRow> = Vec::new();
        let mut seen_exec_bindings: HashSet<(String, String)> = HashSet::new();

        // 1. Exec's own conversations. These are listed whatever the providers
        //    did, and they consume any provider session they own. The store
        //    supplies them newest first. Older builds could have created more
        //    than one conversation for the same provider resume locator, so
        //    retain the same newest-wins policy the store uses when reopening
        //    one. The older durable rows stay untouched; they are simply not
        //    presented as separate copies of one agent session.
        for conversation in &context.conversations {
            let integration_id = integration_id_for_harness(&conversation.harness_id);
            if !enabled_ids.contains(integration_id) {
                continue;
            }
            let provider_id = provider_key(integration_id);
            if let Some(native_session_id) = &conversation.native_session_id {
                let binding = (integration_id.to_string(), native_session_id.clone());
                if !seen_exec_bindings.insert(binding) {
                    continue;
                }
            }
            let matched = conversation.native_session_id.as_ref().and_then(|native| {
                provider_entries.remove(&(integration_id.to_string(), native.clone()))
            });
            let recorded_cwd = matched.as_ref().map(|entry| entry.recorded_cwd.clone());
            let updated_at = matched
                .as_ref()
                .map(|entry| entry.updated_at.max(conversation.updated_at))
                .unwrap_or(conversation.updated_at);
            let (mut resume, mut resume_reason) = match conversation.native_session_id.as_ref() {
                Some(_) => adapters()
                    .iter()
                    .find(|adapter| adapter.provider_id() == provider_id)
                    .map(|adapter| resume_availability(*adapter, &context))
                    .unwrap_or((
                        ResumeAvailability::Unavailable,
                        Some(AgentSessionReason::ResumeUnsupported),
                    )),
                None => (
                    ResumeAvailability::Unavailable,
                    Some(AgentSessionReason::ResumeUnsupported),
                ),
            };
            if let Some(cwd) = &recorded_cwd {
                if !cwd.is_dir() {
                    resume = ResumeAvailability::Unavailable;
                    resume_reason = Some(AgentSessionReason::WorkingCopyUnavailable);
                }
            }
            rows.push(CatalogRow {
                token: mint_token(),
                origin: RowOrigin::Exec,
                integration_id: integration_id.to_string(),
                provider_id,
                experience: adapters()
                    .iter()
                    .find(|adapter| adapter.provider_id() == provider_id)
                    .map(|adapter| adapter.experience())
                    .unwrap_or(AgentExperience::Managed),
                native_session_id: conversation.native_session_id.clone(),
                conversation_id: Some(conversation.conversation_id.clone()),
                thread_id: Some(conversation.thread_id.clone()),
                // OpenCode has no per-session source file; see the provider
                // branch below for why this must stay None.
                source_path: matched.as_ref().and_then(|entry| {
                    (entry.provider_id != super::providers::opencode::OPENCODE_PROVIDER_ID
                        && entry.provider_id
                            != super::providers::antigravity::ANTIGRAVITY_PROVIDER_ID)
                        .then(|| entry.path.clone())
                }),
                recorded_cwd: recorded_cwd.clone(),
                source_fingerprint: matched.as_ref().and_then(|entry| {
                    (entry.provider_id != super::providers::opencode::OPENCODE_PROVIDER_ID
                        && entry.provider_id
                            != super::providers::antigravity::ANTIGRAVITY_PROVIDER_ID)
                        .then_some(entry.fingerprint)
                }),
                title: conversation.title.clone(),
                updated_at,
                resume,
                resume_reason,
                working_copy_label: working_copy_label(
                    recorded_cwd.as_deref(),
                    &threads,
                    conversation.thread_id.as_str(),
                    active_worktree,
                ),
                // Exec-owned conversation metadata remains current when a
                // provider source fails. Only a joined provider fact is stale.
                stale: matched
                    .as_ref()
                    .is_some_and(|entry| stale_providers.contains(canonical_id(entry.provider_id))),
            });
        }

        // 2. Provider sessions Exec has never opened.
        for entry in provider_entries.into_values() {
            let Some(adapter) = super::providers::adapter(entry.provider_id) else {
                continue;
            };
            let owning_thread = thread_for(&entry.recorded_cwd, &threads);
            let (mut resume, mut resume_reason) = resume_availability(adapter, &context);
            let has_safe_destination = if context.key.repository_id == "all" {
                owning_thread.is_some()
            } else {
                !context.threads.is_empty()
            };
            if !entry.recorded_cwd.is_dir() {
                resume = ResumeAvailability::Unavailable;
                resume_reason = Some(AgentSessionReason::WorkingCopyUnavailable);
            } else if !has_safe_destination {
                resume = ResumeAvailability::Unavailable;
                resume_reason = Some(AgentSessionReason::RepositoryUnavailable);
            }
            let title = entry
                .title
                .as_deref()
                .and_then(super::types::sanitize_display_text)
                .unwrap_or_else(|| {
                    super::types::fallback_title(adapter.display_name(), &entry.provider_session_id)
                });
            rows.push(CatalogRow {
                token: mint_token(),
                origin: RowOrigin::Provider,
                integration_id: canonical_id(adapter.provider_id()).to_string(),
                provider_id: adapter.provider_id(),
                experience: adapter.experience(),
                native_session_id: Some(entry.resume_locator.clone()),
                conversation_id: None,
                thread_id: owning_thread.map(|thread| thread.thread_id.clone()),
                // OpenCode and Antigravity sessions share live databases, not one file per
                // session: there is no single source file to revalidate, and
                // the database fingerprint moves on every write.
                source_path: if entry.provider_id
                    == super::providers::opencode::OPENCODE_PROVIDER_ID
                    || entry.provider_id == super::providers::antigravity::ANTIGRAVITY_PROVIDER_ID
                {
                    None
                } else {
                    Some(entry.path.clone())
                },
                recorded_cwd: Some(entry.recorded_cwd.clone()),
                source_fingerprint: if entry.provider_id
                    == super::providers::opencode::OPENCODE_PROVIDER_ID
                    || entry.provider_id == super::providers::antigravity::ANTIGRAVITY_PROVIDER_ID
                {
                    None
                } else {
                    Some(entry.fingerprint)
                },
                title,
                updated_at: entry.updated_at,
                resume,
                resume_reason,
                working_copy_label: if context.key.repository_id == "all" {
                    label_for_cwd(&entry.recorded_cwd, None, None)
                } else {
                    label_for_cwd(
                        &entry.recorded_cwd,
                        directory_identity(&entry.recorded_cwd),
                        active_worktree,
                    )
                },
                stale: stale_providers.contains(canonical_id(entry.provider_id)),
            });
        }

        // Newest first, with a stable tie-break so a cursor cannot skip or
        // repeat a row when several sessions share a timestamp.
        rows.sort_by(|left, right| {
            right
                .updated_at
                .cmp(&left.updated_at)
                .then_with(|| row_key(right).cmp(&row_key(left)))
        });

        // Truncation is reported when the store already had to stop, not only
        // when the merged list overflows here. Otherwise a repository with
        // exactly the cap in conversations and no provider rows would be
        // silently short.
        let truncated = rows.len() > MAX_ROWS_PER_SNAPSHOT || context.conversations_truncated;
        if rows.len() > MAX_ROWS_PER_SNAPSHOT {
            rows.truncate(MAX_ROWS_PER_SNAPSHOT);
        }

        let coverage = coverage_for(&context.enabled_integrations, reports, &rows);
        let (status, reason) = status_of(reports, rows.is_empty(), truncated);
        let tokens = rows
            .iter()
            .enumerate()
            .map(|(index, row)| (row.token.clone(), index))
            .collect();

        Snapshot {
            key: context.key,
            generation,
            built_at: chrono::Utc::now().timestamp(),
            built_at_instant: Instant::now(),
            status,
            reason,
            rows,
            coverage,
            enabled_integrations: context.enabled_integrations,
            tokens,
        }
    }

    fn publish(&self, snapshot: Arc<Snapshot>) {
        let Ok(mut snapshots) = self.snapshots.lock() else {
            return;
        };
        snapshots.retain(|existing| existing.key != snapshot.key);
        snapshots.push(snapshot);
        while snapshots.len() > MAX_SNAPSHOTS {
            snapshots.remove(0);
        }
    }
}

/// Record what a refresh did, in the vocabulary the observability contract
/// allows.
///
/// Provider id, outcome, counts, row total, and an elapsed bucket. Never a home
/// path, a repository path, a source path, a native session id, a title, or a
/// fragment of a transcript. The repository is identified by its opaque id
/// because that is what correlates with the rest of the workspace's records.
fn record_refresh(reports: &[ProviderReport], snapshot: &Snapshot, elapsed_ms: u128) {
    let bucket = match elapsed_ms {
        0..=99 => "under_100ms",
        100..=499 => "under_500ms",
        500..=1_999 => "under_2s",
        2_000..=7_999 => "under_8s",
        _ => "over_8s",
    };
    let providers: Vec<String> = reports
        .iter()
        .filter(|report| report.outcome != ProviderOutcome::Absent)
        .map(|report| {
            format!(
                "{}:{}:{}/{}/{}",
                report.provider_id,
                outcome_code(report.outcome),
                report.admitted,
                report.omitted,
                report.examined
            )
        })
        .collect();
    eprintln!(
        "[agent-sessions] refresh repository={} generation={} status={:?} rows={} elapsed={} providers=[{}]",
        snapshot.key.repository_id,
        snapshot.generation,
        snapshot.status,
        snapshot.rows.len(),
        bucket,
        providers.join(" ")
    );
}

fn outcome_code(outcome: ProviderOutcome) -> &'static str {
    match outcome {
        ProviderOutcome::Complete => "complete",
        ProviderOutcome::Partial => "partial",
        ProviderOutcome::Limited => "limited",
        ProviderOutcome::Absent => "absent",
        ProviderOutcome::Failed(_) => "failed",
    }
}

/// Project one page of a snapshot for the renderer.
///
/// A cursor from a replaced generation returns `CatalogStatus::Changed` with no
/// rows, which tells the hook to keep its scroll anchor and reload page one
/// rather than silently restarting the list.
pub fn page(
    snapshot: &Snapshot,
    cursor: Option<&str>,
    limit: Option<usize>,
) -> AgentSessionCatalogPage {
    let limit = limit.unwrap_or(DEFAULT_PAGE_SIZE).clamp(1, MAX_PAGE_SIZE);
    let start = match cursor {
        None => 0,
        Some(cursor) => match decode_cursor(cursor) {
            Some((generation, index)) if generation == snapshot.generation => index,
            _ => {
                return AgentSessionCatalogPage {
                    repository_id: snapshot.key.repository_id.clone(),
                    generation: snapshot.generation,
                    status: CatalogStatus::Changed,
                    rows: Vec::new(),
                    coverage: snapshot.coverage.clone(),
                    next_cursor: None,
                    updated_at: Some(snapshot.built_at),
                    reason: Some(AgentSessionReason::CatalogChanged),
                    total: snapshot.rows.len(),
                };
            }
        },
    };

    // Saturating, and clamped to the snapshot. A cursor is renderer input: even
    // though it is generation-checked, its index must never be able to overflow
    // an addition or index past the end of the row vector.
    let start = start.min(snapshot.rows.len());
    let end = start.saturating_add(limit).min(snapshot.rows.len());
    let rows: Vec<AgentSessionSummary> = snapshot.rows[start..end].iter().map(summarize).collect();
    let next_cursor = (end < snapshot.rows.len()).then(|| encode_cursor(snapshot.generation, end));

    AgentSessionCatalogPage {
        repository_id: snapshot.key.repository_id.clone(),
        generation: snapshot.generation,
        status: snapshot.status,
        rows,
        coverage: snapshot.coverage.clone(),
        next_cursor,
        updated_at: Some(snapshot.built_at),
        reason: snapshot.reason,
        total: snapshot.rows.len(),
    }
}

/// The empty page for a repository nothing has been scanned for yet.
pub fn uninitialized_page(repository_id: &str) -> AgentSessionCatalogPage {
    AgentSessionCatalogPage {
        repository_id: repository_id.to_string(),
        generation: 0,
        status: CatalogStatus::Uninitialized,
        rows: Vec::new(),
        coverage: Vec::new(),
        next_cursor: None,
        updated_at: None,
        reason: None,
        total: 0,
    }
}

/// Tell the renderer that a cached snapshot no longer matches current Settings.
///
/// The renderer treats this exactly like an invalidated cursor and requests a
/// fresh page, rather than briefly presenting a disabled agent as current.
pub fn changed_page(repository_id: &str) -> AgentSessionCatalogPage {
    AgentSessionCatalogPage {
        repository_id: repository_id.to_string(),
        generation: 0,
        status: CatalogStatus::Changed,
        rows: Vec::new(),
        coverage: Vec::new(),
        next_cursor: None,
        updated_at: None,
        reason: Some(AgentSessionReason::CatalogChanged),
        total: 0,
    }
}

fn summarize(row: &CatalogRow) -> AgentSessionSummary {
    AgentSessionSummary {
        id: row.token.clone(),
        origin: row.origin,
        experience: row.experience,
        agent_id: row.integration_id.clone(),
        title: row.title.clone(),
        updated_at: row.updated_at,
        resume: row.resume,
        resume_reason: row.resume_reason,
        working_copy_label: row.working_copy_label.clone(),
        // Continuing needs something to read. A row with no readable source
        // file - an Exec conversation whose provider keeps none - is opened
        // instead, which is the better action anyway.
        can_continue: row.source_path.is_some(),
        stale: row.stale,
    }
}

/// Aggregate provider outcomes into one honest status.
///
/// The rules that matter: any usable row makes the catalog usable, a provider
/// nobody installed is not an error, and a total failure is only reported when
/// there is genuinely nothing to show.
fn status_of(
    reports: &[ProviderReport],
    empty: bool,
    truncated: bool,
) -> (CatalogStatus, Option<AgentSessionReason>) {
    let mut failure: Option<AgentSessionReason> = None;
    let mut limited = truncated;
    let mut present = 0usize;

    for report in reports {
        match report.outcome {
            ProviderOutcome::Complete => present += 1,
            ProviderOutcome::Partial | ProviderOutcome::Limited => {
                present += 1;
                limited = true;
            }
            ProviderOutcome::Absent => {}
            ProviderOutcome::Failed(reason) => {
                present += 1;
                failure = Some(failure.unwrap_or(reason));
            }
        }
    }

    if empty {
        if let Some(reason) = failure {
            // Nothing readable and at least one provider failed outright.
            return (CatalogStatus::Failed, Some(reason));
        }
        return (CatalogStatus::Empty, None);
    }
    if let Some(reason) = failure {
        return (CatalogStatus::Partial, Some(reason));
    }
    if limited {
        return (
            CatalogStatus::Partial,
            Some(AgentSessionReason::SourceLimited),
        );
    }
    let _ = present;
    (CatalogStatus::Ready, None)
}

/// Build exactly one visibility result for every integration Settings enabled.
///
/// Rows are evidence. Coverage is the explanation when evidence is absent, so
/// this function never converts a missing reader, invalid source row, or empty
/// scope into a fabricated session or a numeric zero.
fn coverage_for(
    integrations: &[EnabledIntegration],
    reports: &[ProviderReport],
    rows: &[CatalogRow],
) -> Vec<IntegrationCoverage> {
    let mut rows_by_integration: HashMap<&str, u64> = HashMap::new();
    for row in rows {
        *rows_by_integration
            .entry(row.integration_id.as_str())
            .or_default() += 1;
    }

    integrations
        .iter()
        .map(|integration| {
            let report = reports
                .iter()
                .find(|report| canonical_id(report.provider_id) == integration.id);
            let state = match (integration.session_source, report) {
                (SessionSourceKind::Unsupported, _)
                    if rows_by_integration.contains_key(integration.id.as_str()) =>
                {
                    CoverageState::Ready
                }
                (SessionSourceKind::Unsupported, _) => CoverageState::UnsupportedHistory,
                (_, None) => CoverageState::Unavailable,
                (_, Some(report)) => match report.outcome {
                    ProviderOutcome::Absent => CoverageState::NoLocalHistory,
                    ProviderOutcome::Complete => {
                        if rows_by_integration.contains_key(integration.id.as_str()) {
                            CoverageState::Ready
                        } else if report.admitted > 0 {
                            CoverageState::NoMatchingProject
                        } else if report.omitted > 0 {
                            CoverageState::Partial
                        } else {
                            CoverageState::NoLocalHistory
                        }
                    }
                    ProviderOutcome::Partial => CoverageState::Partial,
                    ProviderOutcome::Limited => CoverageState::Limited,
                    ProviderOutcome::Failed(AgentSessionReason::SourcePermissionDenied) => {
                        CoverageState::PermissionNeeded
                    }
                    ProviderOutcome::Failed(AgentSessionReason::SourceFormatChanged) => {
                        CoverageState::UnsupportedVersion
                    }
                    ProviderOutcome::Failed(AgentSessionReason::TimedOut) => {
                        CoverageState::TimedOut
                    }
                    ProviderOutcome::Failed(_) => CoverageState::Unavailable,
                },
            };
            IntegrationCoverage {
                integration_id: integration.id.clone(),
                display_name: integration.display_name.clone(),
                state,
                records_examined: report.map(|report| report.examined as u64).unwrap_or(0),
                records_admitted: report.map(|report| report.admitted as u64).unwrap_or(0),
                records_omitted: report.map(|report| report.omitted as u64).unwrap_or(0),
                stale: report
                    .is_some_and(|report| matches!(report.outcome, ProviderOutcome::Failed(_))),
            }
        })
        .collect()
}

/// Whether a discovered provider session can be reopened.
///
/// No worktree gate: every session in this repository family is resumable.
/// A resumed session reopens in its original worktree when Exec still owns it,
/// otherwise in the active worktree the person asked from. Substituting a
/// same-family worktree is safe because the family shares one Git history and
/// the handover names the original directory as untrusted reference, while the
/// current checkout stays authoritative. The renderer still shows
/// `working_copy_label` so the person knows where the session ran.
fn resume_availability(
    adapter: &'static dyn SessionSourceAdapter,
    context: &RefreshContext,
) -> (ResumeAvailability, Option<AgentSessionReason>) {
    match adapter.resume() {
        ResumeContract::ManagedAdapter => {
            if !context
                .launchable_managed_resume_providers
                .iter()
                .any(|id| id == adapter.provider_id())
            {
                return (
                    ResumeAvailability::Unavailable,
                    Some(AgentSessionReason::DestinationUnavailable),
                );
            }
            (ResumeAvailability::Available, None)
        }
        ResumeContract::TerminalAgent { curated_agent_id } => {
            if !context
                .launchable_terminal_agents
                .iter()
                .any(|id| id == curated_agent_id)
            {
                return (
                    ResumeAvailability::Unavailable,
                    Some(AgentSessionReason::DestinationUnavailable),
                );
            }
            (ResumeAvailability::Available, None)
        }
    }
}

fn directory_identity(path: &Path) -> Option<(u64, u64)> {
    fingerprint(path).map(|print| (print.device, print.inode))
}

fn thread_for<'a>(
    path: &Path,
    threads: &'a [(ThreadRef, Option<(u64, u64)>)],
) -> Option<&'a ThreadRef> {
    let identity = directory_identity(path)?;
    threads
        .iter()
        .find(|(_, worktree)| *worktree == Some(identity))
        .map(|(thread, _)| thread)
}

/// The label a row shows when its working copy is not the active one.
///
/// A repository family includes every linked worktree, so a row can belong to a
/// checkout the person is not looking at - and resuming it will modify that
/// checkout, not this one. Saying which one is not a detail.
fn label_for_cwd(
    path: &Path,
    identity: Option<(u64, u64)>,
    active: Option<(u64, u64)>,
) -> Option<String> {
    if identity.is_some() && identity == active {
        return None;
    }
    path.file_name()
        .and_then(|name| name.to_str())
        .and_then(super::types::sanitize_display_text)
}

fn working_copy_label(
    recorded_cwd: Option<&Path>,
    threads: &[(ThreadRef, Option<(u64, u64)>)],
    owning_thread_id: &str,
    active: Option<(u64, u64)>,
) -> Option<String> {
    // An Exec conversation knows its own thread, so its label comes from the
    // thread's worktree rather than from a provider's recorded directory.
    let thread = threads
        .iter()
        .find(|(thread, _)| thread.thread_id == owning_thread_id);
    match thread {
        Some((thread, identity)) => label_for_cwd(&thread.worktree_path, *identity, active),
        None => recorded_cwd.and_then(|path| label_for_cwd(path, None, active)),
    }
}

/// The stable secondary sort key. Never the token, which is random.
fn row_key(row: &CatalogRow) -> String {
    row.conversation_id
        .clone()
        .or_else(|| row.native_session_id.clone())
        .unwrap_or_default()
}

/// A reviewed source-adapter key for a harness id, kept as a `'static` string.
///
/// Parser and resume behavior are compiled-in concepts. A conversation whose
/// harness has no session-source adapter receives the safe fallback here, but
/// keeps its real Settings identity in `CatalogRow::integration_id`.
fn provider_key(harness_id: &str) -> &'static str {
    if canonical_id(harness_id) == "antigravity" {
        return "antigravity";
    }
    for adapter in adapters() {
        if adapter.provider_id() == harness_id {
            return adapter.provider_id();
        }
    }
    // Harnesses Exec can own conversations for without a session source.
    match harness_id {
        "opencode" => "opencode",
        "copilot" => "copilot",
        "kimi_code" => "kimi_code",
        "command_code" => "command_code",
        "grok_build" => "grok_build",
        "antigravity" | "antigravity_cli" => "antigravity",
        _ => "unknown",
    }
}

/// A process-local, unforgeable row handle.
///
/// Random rather than derived. A derived id - even a hashed one - invites
/// somebody to try to construct one, and there is nothing to gain from making
/// this reversible: the mapping lives in the snapshot that minted it, so a
/// token from another repository, another generation, or another process simply
/// is not found.
fn mint_token() -> String {
    format!("as_{}", uuid::Uuid::new_v4().simple())
}

fn encode_cursor(generation: u64, index: usize) -> String {
    format!("{generation}:{index}")
}

fn decode_cursor(cursor: &str) -> Option<(u64, usize)> {
    if cursor.len() > 64 {
        return None;
    }
    let (generation, index) = cursor.split_once(':')?;
    Some((generation.parse().ok()?, index.parse().ok()?))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn context(conversations: Vec<ExecConversationRow>) -> RefreshContext {
        let enabled_integrations = ["codex", "pi"]
            .into_iter()
            .map(|id| {
                let (session_source, usage_source) = super::super::integrations::capabilities(id);
                EnabledIntegration {
                    id: id.to_string(),
                    display_name: id.to_string(),
                    session_source,
                    usage_source,
                }
            })
            .collect();
        RefreshContext {
            key: SnapshotKey {
                user_id: "user-1".into(),
                repository_id: "repo-1".into(),
            },
            identity: RepositoryIdentity {
                device: 1,
                inode: 2,
            },
            home: std::env::temp_dir()
                .join(format!("exec-catalog-{}", uuid::Uuid::new_v4().simple())),
            enabled_integrations,
            active_thread_id: Some("thread-1".into()),
            threads: vec![ThreadRef {
                thread_id: "thread-1".into(),
                worktree_path: std::env::temp_dir(),
            }],
            conversations,
            conversations_truncated: false,
            launchable_terminal_agents: vec!["droid".into()],
            launchable_managed_resume_providers: vec!["codex".into()],
        }
    }

    fn conversation(id: &str, native: Option<&str>, updated_at: i64) -> ExecConversationRow {
        ExecConversationRow {
            conversation_id: id.into(),
            thread_id: "thread-1".into(),
            title: format!("Conversation {id}"),
            harness_id: "codex".into(),
            native_session_id: native.map(|value| value.to_string()),
            updated_at,
        }
    }

    #[test]
    fn pi_exec_conversation_merges_with_its_session_file_locator() {
        // Pi's transcript identifies this session by UUID, but its documented
        // resume RPC takes the session-file path. The path is what the Pi
        // adapter gives to Exec, so an Exec conversation must consume this
        // provider entry instead of appearing alongside it.
        let home =
            std::env::temp_dir().join(format!("exec-catalog-pi-{}", uuid::Uuid::new_v4().simple()));
        let worktree = home.join("worktree");
        let source = home.join(".pi/agent/sessions/project/session.jsonl");
        std::fs::create_dir_all(source.parent().expect("session parent"))
            .expect("session directory");
        std::fs::create_dir_all(worktree.join(".git")).expect("worktree directory");
        std::fs::write(
            &source,
            format!(
                "{{\"type\":\"session\",\"version\":3,\"id\":\"01a07a41\",\"cwd\":\"{}\"}}\n{{\"type\":\"message\",\"message\":{{\"role\":\"user\",\"content\":\"Original Pi prompt\"}}}}\n",
                worktree.display()
            ),
        )
        .expect("Pi fixture");

        let mut refresh_context = context(vec![ExecConversationRow {
            conversation_id: "conversation-a".into(),
            thread_id: "thread-1".into(),
            title: "Continue from Codex: Codex 01a07a41.".into(),
            harness_id: "pi".into(),
            native_session_id: Some(source.display().to_string()),
            updated_at: 20,
        }]);
        refresh_context.home = home.clone();
        let identity =
            super::super::repository_match::resolve_identity(&worktree).expect("worktree identity");
        refresh_context.identity = identity;
        refresh_context.threads = vec![ThreadRef {
            thread_id: "thread-1".into(),
            worktree_path: worktree,
        }];

        let catalog = AgentSessionCatalog::new();
        let snapshot = catalog.refresh(refresh_context);

        let indexed_entry = catalog.index.entry(&source).expect("indexed Pi source");
        assert_eq!(indexed_entry.repository, Some(identity));
        assert_eq!(indexed_entry.resume_locator, source.display().to_string());
        let indexed = catalog.index.rows_for(identity);
        assert_eq!(indexed.len(), 1, "the Pi source belongs to this repository");

        assert_eq!(snapshot.rows.len(), 1, "one Pi session gets one row");
        assert_eq!(snapshot.rows[0].origin, RowOrigin::Exec);
        assert_eq!(
            snapshot.rows[0].source_path.as_deref(),
            Some(source.as_path())
        );

        let _ = std::fs::remove_dir_all(home);
    }

    #[test]
    fn older_exec_rows_for_one_provider_session_are_not_repeated() {
        let catalog = AgentSessionCatalog::new();
        let snapshot = catalog.refresh(context(vec![
            conversation("newest", Some("same-session"), 200),
            conversation("older", Some("same-session"), 100),
        ]));

        assert_eq!(snapshot.rows.len(), 1);
        assert_eq!(snapshot.rows[0].conversation_id.as_deref(), Some("newest"));
    }

    #[test]
    fn exec_conversations_are_listed_without_any_provider_files() {
        let catalog = AgentSessionCatalog::new();
        let snapshot = catalog.refresh(context(vec![
            conversation("a", Some("native-a"), 200),
            conversation("b", None, 100),
        ]));
        assert_eq!(snapshot.rows.len(), 2);
        assert!(snapshot
            .rows
            .iter()
            .all(|row| row.origin == RowOrigin::Exec));
        // Newest first.
        assert_eq!(snapshot.rows[0].conversation_id.as_deref(), Some("a"));
        assert_eq!(snapshot.status, CatalogStatus::Ready);
    }

    #[test]
    fn a_disabled_exec_harness_cannot_bypass_the_settings_scope() {
        let catalog = AgentSessionCatalog::new();
        let mut hidden = conversation("hidden", None, 100);
        hidden.harness_id = "droid".into();

        let snapshot = catalog.refresh(context(vec![hidden]));

        assert!(snapshot.rows.is_empty());
        assert_eq!(snapshot.status, CatalogStatus::Empty);
    }

    #[test]
    fn an_enabled_custom_exec_harness_keeps_its_settings_identity() {
        let catalog = AgentSessionCatalog::new();
        let mut custom = conversation("custom", None, 100);
        custom.harness_id = "terminal:custom:local_agent".into();
        let mut refresh = context(vec![custom]);
        refresh.enabled_integrations = vec![EnabledIntegration {
            id: "terminal:custom:local_agent".into(),
            display_name: "Local agent".into(),
            session_source: SessionSourceKind::Unsupported,
            usage_source: super::super::integrations::UsageSourceKind::Unsupported,
        }];

        let snapshot = catalog.refresh(refresh);

        assert_eq!(snapshot.rows.len(), 1);
        assert_eq!(
            snapshot.rows[0].integration_id,
            "terminal:custom:local_agent"
        );
        assert_eq!(
            page(&snapshot, None, Some(1)).rows[0].agent_id,
            "terminal:custom:local_agent"
        );
        assert_eq!(snapshot.coverage[0].state, CoverageState::Ready);
    }

    #[test]
    fn an_exec_conversation_without_a_provider_session_cannot_offer_terminal_resume() {
        let catalog = AgentSessionCatalog::new();
        let snapshot = catalog.refresh(context(vec![conversation("a", None, 1)]));
        assert_eq!(snapshot.rows[0].resume, ResumeAvailability::Unavailable);
        assert_eq!(
            snapshot.rows[0].resume_reason,
            Some(AgentSessionReason::ResumeUnsupported)
        );
    }

    #[test]
    fn tokens_are_unique_and_scoped_to_their_snapshot() {
        let catalog = AgentSessionCatalog::new();
        let first = catalog.refresh(context(vec![conversation("a", None, 1)]));
        let token = first.rows[0].token.clone();
        assert!(first.row(&token).is_some());

        let second = catalog.refresh(context(vec![conversation("a", None, 1)]));
        assert!(
            second.row(&token).is_none(),
            "a stale token must not resolve"
        );
        assert_ne!(first.generation, second.generation);
    }

    #[test]
    fn find_row_for_user_resolves_across_user_snapshots_but_refuses_other_users() {
        let catalog = AgentSessionCatalog::new();
        let mut first_ctx = context(vec![conversation("a", None, 1)]);
        first_ctx.key.user_id = "user-1".into();
        first_ctx.key.repository_id = "repo-a".into();
        let first = catalog.refresh(first_ctx);
        let token = first.rows[0].token.clone();

        // Resolves for user-1 across scopes
        let found = catalog.find_row_for_user("user-1", &token);
        assert!(found.is_some());
        assert_eq!(found.unwrap().1.token, token);

        // Refuses for another user
        let forbidden = catalog.find_row_for_user("user-2", &token);
        assert!(forbidden.is_none());
    }

    #[test]
    fn only_the_newest_snapshots_are_retained() {
        let catalog = AgentSessionCatalog::new();
        for index in 0..(MAX_SNAPSHOTS + 3) {
            let mut context = context(vec![conversation("a", None, 1)]);
            context.key.repository_id = format!("repo-{index}");
            catalog.refresh(context);
        }
        let key = |repository: &str| SnapshotKey {
            user_id: "user-1".into(),
            repository_id: repository.into(),
        };
        assert!(catalog.snapshot(&key("repo-0")).is_none());
        assert!(catalog
            .snapshot(&key(&format!("repo-{}", MAX_SNAPSHOTS + 2)))
            .is_some());
    }

    #[test]
    fn a_snapshot_is_never_served_to_another_account() {
        let catalog = AgentSessionCatalog::new();
        catalog.refresh(context(vec![conversation("a", None, 1)]));

        let other = SnapshotKey {
            user_id: "user-2".into(),
            repository_id: "repo-1".into(),
        };
        // The repository id is the same string for both accounts. Only the user
        // half of the key keeps one person's rows away from the next.
        assert!(catalog.snapshot(&other).is_none());

        let mine = SnapshotKey {
            user_id: "user-1".into(),
            repository_id: "repo-1".into(),
        };
        assert!(catalog.snapshot(&mine).is_some());
        catalog.forget_user("user-1");
        assert!(catalog.snapshot(&mine).is_none());
    }

    #[test]
    fn a_second_refresh_that_arrived_during_the_first_adopts_its_result() {
        let catalog = Arc::new(AgentSessionCatalog::new());
        let first = catalog.refresh(context(vec![conversation("a", None, 1)]));
        // A caller whose request predates the published snapshot must rebuild;
        // one that arrives afterwards adopts it rather than walking every
        // provider directory again.
        let second = catalog.refresh(context(vec![conversation("a", None, 1)]));
        assert_ne!(first.generation, second.generation);
        let third = catalog.snapshot(&second.key).expect("published");
        assert_eq!(third.generation, second.generation);
    }

    #[test]
    fn a_store_that_had_to_truncate_is_reported_as_partial() {
        let catalog = AgentSessionCatalog::new();
        let mut context = context(vec![conversation("a", None, 1)]);
        context.conversations_truncated = true;
        let snapshot = catalog.refresh(context);
        assert_eq!(snapshot.status, CatalogStatus::Partial);
        assert_eq!(snapshot.reason, Some(AgentSessionReason::SourceLimited));
    }

    #[test]
    fn paging_walks_the_snapshot_once_and_then_stops() {
        let catalog = AgentSessionCatalog::new();
        let rows: Vec<ExecConversationRow> = (0..7)
            .map(|index| conversation(&format!("c{index}"), None, 100 - index))
            .collect();
        let snapshot = catalog.refresh(context(rows));

        let first = page(&snapshot, None, Some(3));
        assert_eq!(first.rows.len(), 3);
        let cursor = first.next_cursor.clone().expect("more pages");
        let second = page(&snapshot, Some(&cursor), Some(3));
        assert_eq!(second.rows.len(), 3);
        let third = page(&snapshot, second.next_cursor.as_deref(), Some(3));
        assert_eq!(third.rows.len(), 1);
        assert!(third.next_cursor.is_none());
    }

    #[test]
    fn a_cursor_from_a_replaced_generation_reports_the_change() {
        let catalog = AgentSessionCatalog::new();
        let first = catalog.refresh(context(vec![conversation("a", None, 1)]));
        let stale = encode_cursor(first.generation.wrapping_sub(1), 0);
        let result = page(&first, Some(&stale), Some(10));
        assert_eq!(result.status, CatalogStatus::Changed);
        assert_eq!(result.reason, Some(AgentSessionReason::CatalogChanged));
        assert!(result.rows.is_empty());
    }

    #[test]
    fn a_malformed_cursor_is_refused_rather_than_reset_to_page_one() {
        let catalog = AgentSessionCatalog::new();
        let snapshot = catalog.refresh(context(vec![conversation("a", None, 1)]));
        for cursor in ["", "abc", "1", ":", "9:notanumber", &"9".repeat(200)] {
            let result = page(&snapshot, Some(cursor), Some(10));
            assert_eq!(result.status, CatalogStatus::Changed, "cursor {cursor:?}");
        }
    }

    #[test]
    fn an_empty_repository_is_empty_and_not_failed() {
        let catalog = AgentSessionCatalog::new();
        let snapshot = catalog.refresh(context(Vec::new()));
        assert_eq!(snapshot.status, CatalogStatus::Empty);
        assert!(snapshot.reason.is_none());
    }

    #[test]
    fn truncation_is_reported_rather_than_silent() {
        let (status, reason) = status_of(
            &[ProviderReport {
                provider_id: "codex",
                outcome: ProviderOutcome::Complete,
                examined: 1,
                parsed: 1,
                admitted: 1,
                omitted: 0,
            }],
            false,
            true,
        );
        assert_eq!(status, CatalogStatus::Partial);
        assert_eq!(reason, Some(AgentSessionReason::SourceLimited));
    }

    #[test]
    fn one_failed_provider_leaves_the_others_usable() {
        let (status, reason) = status_of(
            &[
                ProviderReport {
                    provider_id: "codex",
                    outcome: ProviderOutcome::Complete,
                    examined: 3,
                    parsed: 1,
                    admitted: 1,
                    omitted: 0,
                },
                ProviderReport {
                    provider_id: "pi",
                    outcome: ProviderOutcome::Failed(AgentSessionReason::SourcePermissionDenied),
                    examined: 0,
                    parsed: 0,
                    admitted: 0,
                    omitted: 0,
                },
            ],
            false,
            false,
        );
        assert_eq!(status, CatalogStatus::Partial);
        assert_eq!(reason, Some(AgentSessionReason::SourcePermissionDenied));
    }

    #[test]
    fn an_uninstalled_provider_never_produces_an_error_banner() {
        let (status, reason) = status_of(
            &[ProviderReport {
                provider_id: "droid",
                outcome: ProviderOutcome::Absent,
                examined: 0,
                parsed: 0,
                admitted: 0,
                omitted: 0,
            }],
            true,
            false,
        );
        assert_eq!(status, CatalogStatus::Empty);
        assert!(reason.is_none());
    }
}
