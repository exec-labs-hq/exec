use std::collections::HashMap;
use std::sync::Mutex;

/// One live provider session per account, enforced natively.
///
/// Renderer-side tab deduplication is a convenience, not a control: a ticket is
/// reusable by design so a respawned tab starts the same session, and nothing
/// stopped two tabs from redeeming it at once. Two processes appending to one
/// provider session file is corruption, so the claim lives here, keyed by the
/// account, the provider, and the provider's own session id.
///
/// The holder is the PTY that owns the session. Liveness is asked of the PTY
/// manager rather than tracked separately, which means a crash, an app exit, a
/// worktree archive, or any teardown path that forgets to release still frees
/// the session. A lease that depends on a release call being made is a lease
/// that leaks.
pub struct SessionLeases {
    holders: Mutex<HashMap<(String, String, String), String>>,
}

impl SessionLeases {
    pub fn new() -> Self {
        Self {
            holders: Mutex::new(HashMap::new()),
        }
    }

    /// Claim a session for one PTY, or report the live PTY that already holds
    /// it so the caller can focus that terminal instead of starting another.
    pub fn claim(
        &self,
        user_id: &str,
        provider_id: &str,
        native_session_id: &str,
        holder: &str,
        is_live: &dyn Fn(&str) -> bool,
    ) -> Result<(), String> {
        let mut holders = self
            .holders
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        let key = (
            user_id.to_string(),
            provider_id.to_string(),
            native_session_id.to_string(),
        );
        if let Some(existing) = holders.get(&key) {
            if existing != holder && is_live(existing) {
                return Err(existing.clone());
            }
        }
        // Bounded: one entry per session ever resumed in this process would
        // otherwise accumulate. Dead holders are collected on every claim.
        holders.retain(|_, existing| is_live(existing));
        holders.insert(key, holder.to_string());
        Ok(())
    }

    pub fn release(&self, holder: &str) {
        if let Ok(mut holders) = self.holders.lock() {
            holders.retain(|_, existing| existing != holder);
        }
    }

    pub fn forget_user(&self, user_id: &str) {
        if let Ok(mut holders) = self.holders.lock() {
            holders.retain(|(owner, _, _), _| owner != user_id);
        }
    }
}

impl Default for SessionLeases {
    fn default() -> Self {
        Self::new()
    }
}
