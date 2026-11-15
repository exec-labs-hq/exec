//! Who may look at the screen right now.
//!
//! Invariants:
//! 1. A grant is held through leases: each spoken request opens a lease with its own `lease_id`,
//!    and a conversation's grant is valid only while at least one lease on it remains open.
//! 2. Ending a lease releases only that lease; if `end` arrives before its `begin` (a fast abort),
//!    a bounded short-lived tombstone refuses the late `begin`.
//! 3. The 20-minute `GRANT_TTL_MS` lifetime is a safety backstop only, never the normal end path.
//! 4. All grants are cleared when the voice call ends, the Console page starts loading (reload),
//!    the Core MCP connection ends, or the signed-in account signs out or changes.
//! 5. At most `MAX_GRANTS` conversations may hold grants at once; grants with no open lease or
//!    from an earlier account epoch are evicted first so stale entries never block the next user.
//! 6. `screen_read` re-checks grant and owner validity after display capture returns, discarding
//!    both pixels and OCR/accessibility text if the grant was revoked during capture.
//! 7. Only the spoken request path opens a lease; typed messages never invoke `screen_grant_begin`.

use std::collections::{HashMap, HashSet, VecDeque};

use super::ownership::Owner;

/// Safety backstop for a forgotten grant; spoken requests end their lease explicitly.
const GRANT_TTL_MS: u64 = 20 * 60 * 1000;
/// Conversations that can hold a screen grant at once.
const MAX_GRANTS: usize = 8;
/// Outlives the 45-second `invokeFinite` IPC watchdog so an aborted `begin` is always caught.
const TOMBSTONE_TTL_MS: u64 = 60_000;
/// Bounded at 8 tombstones per allowed conversation slot (`8 * MAX_GRANTS`).
const MAX_TOMBSTONES: usize = MAX_GRANTS * 8;

/// Why a request was refused. Each message is written for the agent that will read it.
#[derive(Debug, PartialEq, Eq)]
pub enum Refusal {
    NotGranted,
    TooMany,
}

impl Refusal {
    pub fn message(&self) -> String {
        match self {
            Self::NotGranted => "Looking at the screen is only available while the person is on a voice call and asked you something by voice. Answer in text instead.".into(),
            Self::TooMany => "Too many spoken requests are being answered at once.".into(),
        }
    }
}

struct Grant {
    last_used_ms: u64,
    owner: Owner,
    leases: HashSet<String>,
}

struct Tombstone {
    conversation: String,
    lease_id: String,
    recorded_at_ms: u64,
}

#[derive(Default)]
pub struct Grants {
    by_conversation: HashMap<String, Grant>,
    tombstones: VecDeque<Tombstone>,
    generation: u64,
}

fn valid_lease_id(lease_id: &str) -> bool {
    lease_id.trim() == lease_id
        && !lease_id.is_empty()
        && lease_id.len() <= 128
        && !lease_id.chars().any(char::is_control)
}

impl Grants {
    pub fn generation(&self) -> u64 {
        self.generation
    }

    #[cfg(test)]
    pub fn tombstone_count(&self) -> usize {
        self.tombstones.len()
    }

    /// Open `lease_id` on `conversation` when no `clear_all` has happened since `expected_generation`.
    pub fn begin_at_generation(
        &mut self,
        conversation: &str,
        lease_id: &str,
        owner: Owner,
        now_ms: u64,
        expected_generation: u64,
    ) -> Result<(), Refusal> {
        if self.generation != expected_generation {
            return Err(Refusal::NotGranted);
        }
        self.begin(conversation, lease_id, owner, now_ms)
    }

    /// Open `lease_id` allowing `conversation` to look at the screen.
    pub fn begin(
        &mut self,
        conversation: &str,
        lease_id: &str,
        owner: Owner,
        now_ms: u64,
    ) -> Result<(), Refusal> {
        if !valid_lease_id(lease_id) {
            return Err(Refusal::NotGranted);
        }
        self.reap(now_ms);
        if let Some(pos) = self
            .tombstones
            .iter()
            .position(|entry| entry.conversation == conversation && entry.lease_id == lease_id)
        {
            self.tombstones.remove(pos);
            return Err(Refusal::NotGranted);
        }
        // Evict empty-lease entries and any stale entries from an earlier signed-in account/epoch.
        self.by_conversation
            .retain(|_, grant| !grant.leases.is_empty() && grant.owner == owner);

        if let Some(existing) = self.by_conversation.get_mut(conversation) {
            existing.last_used_ms = now_ms;
            existing.owner = owner;
            existing.leases.insert(lease_id.to_owned());
            return Ok(());
        }
        if self.by_conversation.len() >= MAX_GRANTS {
            return Err(Refusal::TooMany);
        }
        let mut leases = HashSet::new();
        leases.insert(lease_id.to_owned());
        self.by_conversation.insert(
            conversation.to_owned(),
            Grant {
                last_used_ms: now_ms,
                owner,
                leases,
            },
        );
        Ok(())
    }

    /// Release `lease_id` on `conversation`, or leave a bounded tombstone if `begin` is still in flight.
    pub fn end(&mut self, conversation: &str, lease_id: &str, now_ms: u64) {
        if !valid_lease_id(lease_id) {
            return;
        }
        self.reap(now_ms);
        if let Some(grant) = self.by_conversation.get_mut(conversation) {
            if grant.leases.remove(lease_id) {
                if grant.leases.is_empty() {
                    self.by_conversation.remove(conversation);
                }
                return;
            }
        }
        if self
            .tombstones
            .iter()
            .any(|entry| entry.conversation == conversation && entry.lease_id == lease_id)
        {
            return;
        }
        while self.tombstones.len() >= MAX_TOMBSTONES {
            self.tombstones.pop_front();
        }
        self.tombstones.push_back(Tombstone {
            conversation: conversation.to_owned(),
            lease_id: lease_id.to_owned(),
            recorded_at_ms: now_ms,
        });
    }

    /// Clear every grant and fence out any in-flight `begin`.
    pub fn clear_all(&mut self) {
        self.by_conversation.clear();
        self.tombstones.clear();
        self.generation = self.generation.wrapping_add(1);
    }

    /// The account `conversation` was granted for, if at least one lease is still open.
    pub fn require(&mut self, conversation: &str, now_ms: u64) -> Result<Owner, Refusal> {
        self.reap(now_ms);
        let grant = self
            .by_conversation
            .get_mut(conversation)
            .filter(|grant| !grant.leases.is_empty())
            .ok_or(Refusal::NotGranted)?;
        grant.last_used_ms = now_ms;
        Ok(grant.owner.clone())
    }

    fn reap(&mut self, now_ms: u64) {
        self.by_conversation.retain(|_, grant| {
            !grant.leases.is_empty() && now_ms.saturating_sub(grant.last_used_ms) < GRANT_TTL_MS
        });
        self.tombstones
            .retain(|entry| now_ms.saturating_sub(entry.recorded_at_ms) < TOMBSTONE_TTL_MS);
    }
}

#[cfg(test)]
#[path = "grants_tests.rs"]
mod tests;
