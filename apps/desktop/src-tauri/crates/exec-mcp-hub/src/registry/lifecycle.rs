//! Session admission and provider replay use one authoritative Registry owner.
use super::{Provider, Registry, SessionMetadata};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::Arc;

impl Registry {
    pub fn session_metadata(&self, session: &str) -> Option<SessionMetadata> {
        self.state
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .admissions
            .get(session)
    }

    #[cfg(test)]
    pub(crate) fn session_started(
        &self,
        session: &str,
        project: Option<&str>,
        workspace: Option<&str>,
        harness: Option<&str>,
    ) {
        self.session_started_owned(session, project, workspace, harness, None);
    }

    pub(crate) fn session_started_owned(
        &self,
        session: &str,
        project: Option<&str>,
        workspace: Option<&str>,
        harness: Option<&str>,
        external_owner: Option<&str>,
    ) {
        let (metadata, providers) = {
            let mut state = self
                .state
                .write()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            let metadata =
                state
                    .admissions
                    .admit_owned(session, project, workspace, harness, external_owner);
            let providers = state
                .providers
                .values()
                .map(|entry| entry.provider.clone())
                .collect::<Vec<_>>();
            (metadata, providers)
        };
        for provider in providers {
            if let Some(metadata) = &metadata {
                self.deliver_started(&provider, session, metadata);
            } else {
                end(&provider, session);
            }
        }
    }

    pub(crate) fn session_ended(&self, session: &str) {
        let providers = {
            let mut state = self
                .state
                .write()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if state.admissions.get(session).is_none() {
                return;
            }
            state.admissions.remove(session);
            state
                .providers
                .values()
                .map(|entry| entry.provider.clone())
                .collect::<Vec<_>>()
        };
        for provider in providers {
            end(&provider, session);
        }
    }

    pub(crate) fn external_session_ended(&self, owner: &str) {
        let sessions = self
            .state
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .admissions
            .snapshot();
        for (session, metadata) in sessions {
            if session == owner || metadata.external_owner.as_deref() == Some(owner) {
                self.session_ended(&session);
            }
        }
    }

    pub(super) fn replay_sessions(
        &self,
        provider: &Arc<dyn Provider>,
        metadata: Vec<(String, SessionMetadata)>,
    ) {
        for (session, record) in metadata {
            self.deliver_started(provider, &session, &record);
        }
    }

    fn deliver_started(
        &self,
        provider: &Arc<dyn Provider>,
        session: &str,
        record: &SessionMetadata,
    ) {
        if !self.delivery_current(provider, session, record) {
            return;
        }
        let _ = catch_unwind(AssertUnwindSafe(|| {
            provider.session_started(
                session,
                record.project_id.as_deref(),
                record.workspace_path.as_deref(),
                record.harness_id.as_deref(),
            );
        }));
        if !self.delivery_current(provider, session, record) {
            end(provider, session);
        }
    }

    fn delivery_current(
        &self,
        provider: &Arc<dyn Provider>,
        session: &str,
        record: &SessionMetadata,
    ) -> bool {
        let provider_id = provider.id();
        let state = self
            .state
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        state
            .providers
            .get(provider_id)
            .is_some_and(|entry| Arc::ptr_eq(&entry.provider, provider))
            && state.admissions.get(session).as_ref() == Some(record)
    }
}

fn end(provider: &Arc<dyn Provider>, session: &str) {
    let _ = catch_unwind(AssertUnwindSafe(|| provider.session_ended(session)));
}
