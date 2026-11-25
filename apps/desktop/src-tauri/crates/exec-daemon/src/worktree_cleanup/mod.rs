//! Account-owned retention of clean, inactive Exec worktrees.

mod settings;
pub(crate) use settings::{CleanupDays, WorktreeCleanup, WorktreeConsumer};

use std::sync::Arc;
use std::time::Duration;

use exec_domain::auth_session::{AccountLease, AuthSessionPort};
use exec_domain::reliability::ServiceError;
use exec_domain::repository_operations::{ArchiveLease, InactiveWorktreeArchive};
use exec_domain::store::Thread;

use crate::loop_engine::worker_owner::StopToken;
use crate::services::Services;

const DAILY_CHECK: Duration = Duration::from_secs(24 * 60 * 60);
const CATCH_UP: Duration = Duration::from_secs(60);
const CANDIDATES_PER_PASS: i64 = 8;

pub(crate) async fn run(services: Services, stop: StopToken) {
    let mut cursor = String::new();
    let mut previous_owner = None;
    loop {
        if stop.is_stopped() || services.worktree_cleanup.is_stopping() {
            return;
        }
        let mut delay = DAILY_CHECK;
        let policy = {
            let lookup = services.clone();
            let readiness = tokio::task::spawn_blocking(move || load_policy(&lookup)).await;
            match readiness {
                Ok(Ok(policy)) => policy,
                Ok(Err(quiet_delay)) => {
                    delay = quiet_delay;
                    None
                }
                Err(_) => None,
            }
        };
        if let Some((account, days, generation)) = policy {
            let owner = (account.clone(), generation);
            if previous_owner.as_ref() != Some(&owner) {
                cursor.clear();
            }
            previous_owner = Some(owner);
            let cutoff = services
                .now_ms()
                .div_euclid(1000)
                .saturating_sub(days.seconds());
            if let Some(next) = sweep(&services, &stop, &account, generation, cutoff, &cursor).await
            {
                cursor = next;
                delay = CATCH_UP;
            } else {
                cursor.clear();
            }
        }
        // A connection closing and a saved preference both wake an idle pass.
        tokio::select! {
            _ = services.worktree_cleanup.wake.notified() => {},
            _ = tokio::time::sleep(delay) => {},
        }
    }
}

fn load_policy(services: &Services) -> Result<Option<(AccountLease, CleanupDays, u64)>, Duration> {
    // No client can currently display or modify a workspace. Request workers
    // keep the same lease after disconnect until their accepted work drains.
    let Ok(idle) = services.worktree_cleanup.consumers.try_write() else {
        return Ok(None);
    };
    let Some(remaining) = services.worktree_cleanup.remaining_quiet_time() else {
        return Ok(None);
    };
    if !remaining.is_zero() {
        return Err(remaining);
    }
    drop(idle);
    let Some(account) = services.accounts.current_account().ok().flatten() else {
        return Ok(None);
    };
    let Ok((days, generation)) = services.worktree_cleanup.snapshot(&account.user_id) else {
        return Ok(None);
    };
    Ok(days.map(|days| (account, days, generation)))
}

async fn sweep(
    services: &Services,
    stop: &StopToken,
    account: &AccountLease,
    generation: u64,
    cutoff: i64,
    cursor: &str,
) -> Option<String> {
    let store = services.store.clone();
    let user = account.user_id.clone();
    let after = cursor.to_owned();
    let candidates = tokio::task::spawn_blocking(move || {
        store.inactive_worktree_candidates(&user, cutoff, &after, CANDIDATES_PER_PASS)
    })
    .await
    .ok()?
    .ok()?;
    let more = candidates.len() == CANDIDATES_PER_PASS as usize;
    let last = candidates.last()?.id.clone();
    for candidate in candidates {
        if stop.is_stopped() || !services.worktree_cleanup.current(generation) {
            return None;
        }
        if let Err(error) =
            archive_candidate(services, account, generation, cutoff, candidate).await
        {
            eprintln!(
                "[worktree cleanup] could not archive candidate: {}",
                error.code
            );
        }
    }
    more.then_some(last)
}

async fn archive_candidate(
    services: &Services,
    account: &AccountLease,
    generation: u64,
    cutoff: i64,
    thread: Thread,
) -> Result<(), ServiceError> {
    let Some(_thread_lease) = services
        .harness
        .try_admit_thread_archive(&account.user_id, &thread.id)
    else {
        return Ok(());
    };
    let request = InactiveWorktreeArchive {
        operations: services
            .operations
            .for_request(&account.user_id, "worktree-cleanup"),
        store: services.store.clone(),
        private_roots: services.private_roots.clone(),
        visible_roots: services.visible_roots.clone(),
        user_id: account.user_id.clone(),
    };
    let owner = services.clone();
    let authority = account.clone();
    let permitted: Arc<dyn Fn() -> bool + Send + Sync> = Arc::new(move || {
        owner.worktree_cleanup.current(generation)
            && owner.accounts.validate(&authority).is_ok()
            && !owner.ptys.has_live_terminals()
            && !owner.harness.has_active_turns()
            && !owner.harness.has_active_scoped_sessions()
            && owner
                .harness
                .physical_session_ids(&authority.user_id)
                .is_ok_and(|sessions| sessions.is_empty())
    });
    let verify = permitted.clone();
    let owner = services.clone();
    let user = account.user_id.clone();
    let identity = thread.clone();
    let claim = move |operation_id: String| {
        let Ok(_idle) = owner.worktree_cleanup.consumers.try_write() else {
            return Ok(false);
        };
        if !verify()
            || owner.worktree_cleanup.remaining_quiet_time() != Some(Duration::ZERO)
            || owner.operations.has_active_other_than(&user, &operation_id)
        {
            return Ok(false);
        }
        owner
            .store
            .claim_inactive_worktree_archive(&user, &identity, cutoff)
            .map_err(|_| ServiceError::internal())
    };
    let owner = services.clone();
    let user = account.user_id.clone();
    let verify = permitted.clone();
    let removal_lease = move |operation_id: String| {
        let guard = owner
            .worktree_cleanup
            .consumers
            .clone()
            .try_write_owned()
            .ok()?;
        (verify()
            && owner.worktree_cleanup.remaining_quiet_time() == Some(Duration::ZERO)
            && !owner.operations.has_active_other_than(&user, &operation_id))
        .then(|| Box::new(RemovalLease { _guard: guard }) as Box<dyn ArchiveLease>)
    };
    request.run(thread, claim, permitted, removal_lease).await
}

struct RemovalLease {
    _guard: tokio::sync::OwnedRwLockWriteGuard<()>,
}
impl ArchiveLease for RemovalLease {}
