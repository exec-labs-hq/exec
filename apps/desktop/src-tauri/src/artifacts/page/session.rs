//! Opened artifact views: which view an unguessable token may show.
//!
//! Authority is captured once, when the Console opens an artifact, and referenced by token
//! afterwards. A token lets the Console show one artifact view in a page for as long as it
//! stays in this bounded registry. A page keeps its own copy of the view once it is showing.
use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex, PoisonError};

use crate::artifacts::files::{ArtifactGrant, Root};

/// Views kept at once. Opening more evicts the oldest; a page already showing it is unaffected.
const MAX_SESSIONS: usize = 32;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct PageSession {
    pub(crate) artifact_id: String,
    pub(crate) thread_id: String,
    pub(crate) worktree: std::path::PathBuf,
    pub(crate) roots: Vec<String>,
    pub(crate) read_only: bool,
    pub(crate) root: Root,
    pub(crate) slug: String,
    pub(crate) version_id: Option<String>,
    pub(crate) entry: String,
}

impl PageSession {
    pub(crate) fn new(
        grant: &ArtifactGrant,
        root: Root,
        artifact_id: &str,
        slug: &str,
        version_id: Option<&str>,
        entry: &str,
    ) -> Self {
        Self {
            artifact_id: artifact_id.to_owned(),
            thread_id: grant.thread_id.clone(),
            worktree: grant.worktree.clone(),
            roots: grant.roots.clone(),
            read_only: grant.read_only,
            root,
            slug: slug.to_owned(),
            version_id: version_id.map(str::to_owned),
            entry: entry.to_owned(),
        }
    }

    /// Authorization canonicalizes grant.worktree before constructing a session. Hash that
    /// native-owned scope without adding filesystem work to WebKit/main-thread callbacks.
    pub(crate) fn origin_key(&self) -> String {
        super::origin_key(&self.worktree, &self.artifact_id)
    }

    pub(crate) fn grant(&self) -> ArtifactGrant {
        ArtifactGrant {
            thread_id: self.thread_id.clone(),
            worktree: self.worktree.clone(),
            roots: self.roots.clone(),
            read_only: self.read_only,
        }
    }

    /// Same artifact view, ignoring the entry file (which may change between opens).
    fn same_view(&self, other: &Self) -> bool {
        self.artifact_id == other.artifact_id
            && self.thread_id == other.thread_id
            && self.worktree == other.worktree
            && self.root == other.root
            && self.slug == other.slug
            && self.version_id == other.version_id
    }
}

#[derive(Default)]
struct Inner {
    sessions: HashMap<String, Arc<PageSession>>,
    order: VecDeque<String>,
}

#[derive(Default)]
pub(crate) struct SessionRegistry {
    inner: Mutex<Inner>,
}

impl SessionRegistry {
    /// Registers `session` and returns its token. Re-opening the same view reuses the token,
    /// so an unrelated refresh does not look like a different view to the Console.
    pub(crate) fn register(&self, session: PageSession) -> String {
        let mut inner = self.inner.lock().unwrap_or_else(PoisonError::into_inner);
        let existing = inner
            .sessions
            .iter()
            .find(|(_, current)| current.same_view(&session))
            .map(|(token, _)| token.clone());
        if let Some(token) = existing {
            inner.sessions.insert(token.clone(), Arc::new(session));
            return token;
        }
        let token = uuid::Uuid::new_v4().simple().to_string();
        inner.sessions.insert(token.clone(), Arc::new(session));
        inner.order.push_back(token.clone());
        while inner.order.len() > MAX_SESSIONS {
            if let Some(oldest) = inner.order.pop_front() {
                inner.sessions.remove(&oldest);
            }
        }
        token
    }

    pub(crate) fn get(&self, token: &str) -> Option<Arc<PageSession>> {
        let inner = self.inner.lock().unwrap_or_else(PoisonError::into_inner);
        inner.sessions.get(token).cloned()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn session(slug: &str, version: Option<&str>, entry: &str) -> PageSession {
        PageSession {
            read_only: false,
            artifact_id: "art_a".into(),
            thread_id: "t".into(),
            worktree: "/w".into(),
            roots: vec!["/w".into()],
            root: Root::Saved,
            slug: slug.into(),
            version_id: version.map(Into::into),
            entry: entry.into(),
        }
    }

    #[test]
    fn same_view_reuses_the_token_and_refreshes_the_entry() {
        let registry = SessionRegistry::default();
        let first = registry.register(session("a", None, "index.html"));
        let again = registry.register(session("a", None, "home.html"));
        assert_eq!(first, again);
        assert_eq!(registry.get(&first).unwrap().entry, "home.html");
        assert_ne!(
            first,
            registry.register(session("a", Some("v1"), "index.html"))
        );
    }

    #[test]
    fn registry_is_bounded_and_evicts_the_oldest() {
        let registry = SessionRegistry::default();
        let first = registry.register(session("s0", None, "index.html"));
        for n in 1..=MAX_SESSIONS {
            registry.register(session(&format!("s{n}"), None, "index.html"));
        }
        assert!(registry.get(&first).is_none());
        assert_eq!(registry.inner.lock().unwrap().sessions.len(), MAX_SESSIONS);
    }

    #[test]
    fn tokens_are_unguessable_hex() {
        let token = SessionRegistry::default().register(session("a", None, "index.html"));
        assert_eq!(token.len(), 32);
        assert!(token.bytes().all(|b| b.is_ascii_hexdigit()));
    }
}
