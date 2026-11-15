//! Who may look at the screen right now.
//!
//! Why: an agent that was asked a question by voice may be shown the person's screen. An agent that
//! was not, may not. The permission is therefore a grant that the Console hands out when it
//! delivers a spoken request to a conversation, that names exactly that conversation, and that ends
//! when the request does, or after a quiet spell.
//! How it fits: the Console calls `begin` and `end` through commands, and `screen_read` calls
//! `require` before anything is captured. Time is passed in so the rules test without waiting.

use std::collections::HashMap;

use super::ownership::Owner;

/// A grant unused for this long is gone. A request is minutes; this only reaps forgotten ones.
const GRANT_TTL_MS: u64 = 20 * 60 * 1000;
/// Conversations that can be looking at once. A person follows one explanation by ear.
const MAX_GRANTS: usize = 8;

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
}

#[derive(Default)]
pub struct Grants {
    by_conversation: HashMap<String, Grant>,
}

impl Grants {
    /// Start allowing `conversation` to look at the screen. Replaces an earlier grant.
    pub fn begin(&mut self, conversation: &str, owner: Owner, now_ms: u64) -> Result<(), Refusal> {
        self.reap(now_ms);
        if !self.by_conversation.contains_key(conversation)
            && self.by_conversation.len() >= MAX_GRANTS
        {
            return Err(Refusal::TooMany);
        }
        self.by_conversation.insert(
            conversation.to_owned(),
            Grant {
                last_used_ms: now_ms,
                owner,
            },
        );
        Ok(())
    }

    /// Remove the grant: the request is over.
    pub fn end(&mut self, conversation: &str) {
        self.by_conversation.remove(conversation);
    }

    /// The account `conversation` was granted for, if the grant is still good. Its clock restarts.
    pub fn require(&mut self, conversation: &str, now_ms: u64) -> Result<Owner, Refusal> {
        self.reap(now_ms);
        let grant = self
            .by_conversation
            .get_mut(conversation)
            .ok_or(Refusal::NotGranted)?;
        grant.last_used_ms = now_ms;
        Ok(grant.owner.clone())
    }

    fn reap(&mut self, now_ms: u64) {
        self.by_conversation
            .retain(|_, grant| now_ms.saturating_sub(grant.last_used_ms) < GRANT_TTL_MS);
    }
}

#[cfg(test)]
#[path = "grants_tests.rs"]
mod tests;
