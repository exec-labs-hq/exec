//! Validated hello metadata retained by the existing hub session owner.
use exec_mcp_protocol::limits::MAX_SESSIONS;
use std::collections::HashMap;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SessionMetadata {
    pub revision: u64,
    pub project_id: Option<String>,
    pub workspace_path: Option<String>,
    pub harness_id: Option<String>,
    pub external_owner: Option<String>,
}

#[derive(Default)]
pub(super) struct Admissions {
    entries: HashMap<String, SessionMetadata>,
    next_revision: u64,
}

impl Admissions {
    #[cfg(test)]
    pub(super) fn admit(
        &mut self,
        session: &str,
        project: Option<&str>,
        workspace: Option<&str>,
        harness: Option<&str>,
    ) -> Option<SessionMetadata> {
        self.admit_owned(session, project, workspace, harness, None)
    }

    pub(super) fn admit_owned(
        &mut self,
        session: &str,
        project: Option<&str>,
        workspace: Option<&str>,
        harness: Option<&str>,
        external_owner: Option<&str>,
    ) -> Option<SessionMetadata> {
        if !bounded(session, 512)
            || project.is_some_and(|value| !bounded(value, 512))
            || workspace.is_some_and(|value| !bounded(value, 4096))
            || harness.is_some_and(|value| !bounded(value, 512))
            || external_owner.is_some_and(|value| !bounded(value, 512))
        {
            self.entries.remove(session);
            return None;
        }
        if self.entries.len() >= MAX_SESSIONS && !self.entries.contains_key(session) {
            return None;
        }
        let Some(revision) = self.next_revision.checked_add(1) else {
            self.entries.remove(session);
            return None;
        };
        self.next_revision = revision;
        let metadata = SessionMetadata {
            revision,
            project_id: project.map(str::to_owned),
            workspace_path: workspace.map(str::to_owned),
            harness_id: harness.map(str::to_owned),
            external_owner: external_owner.map(str::to_owned),
        };
        self.entries.insert(session.to_owned(), metadata.clone());
        Some(metadata)
    }

    pub(super) fn remove(&mut self, session: &str) {
        self.entries.remove(session);
    }

    pub(super) fn get(&self, session: &str) -> Option<SessionMetadata> {
        self.entries.get(session).cloned()
    }

    pub(super) fn snapshot(&self) -> Vec<(String, SessionMetadata)> {
        self.entries
            .iter()
            .map(|(session, metadata)| (session.clone(), metadata.clone()))
            .collect()
    }
}

fn bounded(value: &str, maximum: usize) -> bool {
    !value.trim().is_empty() && value.len() <= maximum
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hintless_admission_is_distinct_from_unknown_and_cannot_be_evicted() {
        let mut admissions = Admissions::default();
        for index in 0..MAX_SESSIONS {
            assert!(admissions
                .admit(&format!("session-{index}"), None, None, None)
                .is_some());
        }
        assert_eq!(admissions.get("session-0").unwrap().workspace_path, None);
        assert!(admissions.admit("overflow", None, None, None).is_none());
        assert!(admissions.get("session-0").is_some());
        admissions.remove("session-1");
        assert!(admissions.admit("replacement", None, None, None).is_some());
    }

    #[test]
    fn invalid_repeat_removes_only_its_own_admission() {
        let mut admissions = Admissions::default();
        admissions.admit("a", None, Some("/owned"), None).unwrap();
        admissions.admit("b", None, None, None).unwrap();
        assert!(admissions.admit("a", None, Some(" "), None).is_none());
        assert!(admissions.get("a").is_none());
        assert!(admissions.get("b").is_some());
    }

    #[test]
    fn identical_re_admission_is_fresh_and_revision_overflow_fails_closed() {
        let mut admissions = Admissions::default();
        let first = admissions.admit("a", None, None, None).unwrap();
        let second = admissions.admit("a", None, None, None).unwrap();
        assert_ne!(first.revision, second.revision);
        admissions.next_revision = u64::MAX;
        assert!(admissions.admit("a", None, None, None).is_none());
        assert!(admissions.get("a").is_none());
        assert_eq!(admissions.next_revision, u64::MAX);
    }

    #[test]
    fn optional_values_are_nonempty_and_bounded_by_utf8_bytes() {
        let mut admissions = Admissions::default();
        let project = "é".repeat(257);
        assert!(admissions.admit("a", Some(&project), None, None).is_none());
        assert!(admissions.admit("a", None, None, Some("")).is_none());
        assert!(admissions
            .admit("a", None, Some(&"a".repeat(4096)), None)
            .is_some());
        assert!(admissions
            .admit("a", None, Some(&"a".repeat(4097)), None)
            .is_none());
    }
}
