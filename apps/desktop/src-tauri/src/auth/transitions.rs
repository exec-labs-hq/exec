use super::*;

impl AuthService {
    pub(crate) fn prepare_candidate(
        &self,
        token: String,
        expires_at: i64,
        user: PublicUser,
        organization: ActiveOrganization,
    ) -> Result<session_sync::CandidateSession, String> {
        Self::validate(&token, expires_at, &user)?;
        let organization = organization.normalized()?;
        let transition_epoch = self.transition_epoch();
        Ok(session_sync::CandidateSession {
            token,
            expires_at,
            user,
            organization,
            transition_epoch,
        })
    }

    pub(crate) fn candidate_principal(
        &self,
        candidate: &session_sync::CandidateSession,
    ) -> Option<exec_daemon::wire::WirePrincipal> {
        Some(exec_daemon::wire::WirePrincipal {
            user_id: candidate.user.id.clone(),
            user: Some(candidate.user.clone()),
            organization_id: candidate.organization.id.clone(),
            organization_role: candidate.organization.role.clone(),
        })
    }

    #[cfg(test)]
    pub(crate) fn commit_candidate(
        &self,
        candidate: session_sync::CandidateSession,
    ) -> Result<session_sync::CommitOutcome, String> {
        let _guard = self
            .transition_lock
            .lock()
            .map_err(|_| "transition_lock_poisoned".to_string())?;
        self.commit_candidate_locked(candidate)
    }

    pub(super) fn commit_candidate_locked(
        &self,
        candidate: session_sync::CandidateSession,
    ) -> Result<session_sync::CommitOutcome, String> {
        if self.transition_epoch() != candidate.transition_epoch {
            return Err("stale_session_transition".to_string());
        }
        let mut current = self
            .session
            .write()
            .map_err(|_| "auth_unavailable".to_string())?;
        let became_signed_in = current.is_none();
        let previous_user_id = current.as_ref().map(|s| s.user.id.clone());
        let previous_organization_id = current
            .as_ref()
            .and_then(|s| s.active_organization_id.clone());
        let previous_role = current
            .as_ref()
            .and_then(|s| s.active_organization_role.clone());
        let next_role = candidate.organization.role.clone();
        let generation = current
            .as_ref()
            .map_or(1, |session| session.generation.saturating_add(1));
        let active_org_id = candidate.organization.id.clone();
        *current = Some(ClerkSession {
            token: candidate.token.clone(),
            expires_at: candidate.expires_at,
            generation,
            user: candidate.user.clone(),
            active_organization_id: candidate.organization.id,
            active_organization_role: candidate.organization.role,
        });
        drop(current);
        if previous_user_id.as_deref() != Some(candidate.user.id.as_str())
            || previous_organization_id != active_org_id
            || previous_role != next_role
        {
            self.transition_generation.fetch_add(1, Ordering::AcqRel);
        }
        self.session_changed.send_replace(());
        Ok(session_sync::CommitOutcome {
            generation,
            became_signed_in,
            token: candidate.token,
            expires_at: candidate.expires_at,
            user_id: candidate.user.id,
            previous_user_id,
            previous_organization_id,
            active_organization_id: active_org_id,
        })
    }

    #[cfg(test)]
    pub(crate) fn synchronize(
        &self,
        token: String,
        expires_at: i64,
        user: PublicUser,
        organization: ActiveOrganization,
    ) -> Result<(u64, bool), String> {
        let candidate = self.prepare_candidate(token, expires_at, user, organization)?;
        let outcome = self.commit_candidate(candidate)?;
        Ok((outcome.generation, outcome.became_signed_in))
    }

    fn validate(token: &str, expires_at: i64, user: &PublicUser) -> Result<(), String> {
        if token.trim().is_empty() || user.id.trim().is_empty() {
            return Err("invalid_session".to_string());
        }
        if expires_at <= Utc::now().timestamp() {
            return Err("expired_session".to_string());
        }
        Ok(())
    }

    #[cfg(test)]
    pub(crate) fn clear(&self) -> Result<bool, String> {
        let _guard = self
            .transition_lock
            .lock()
            .map_err(|_| "transition_lock_poisoned".to_string())?;
        self.clear_locked()
    }

    pub(super) fn clear_locked(&self) -> Result<bool, String> {
        self.transition_generation.fetch_add(1, Ordering::AcqRel);
        self.oauth_epoch.store(0, Ordering::Release);
        self.pending_oauth_callback
            .write()
            .map_err(|_| "auth_unavailable")?
            .take();
        let mut current = self
            .session
            .write()
            .map_err(|_| "auth_unavailable".to_string())?;
        let was_signed_in = current.is_some();
        *current = None;
        drop(current);
        if was_signed_in {
            self.session_changed.send_replace(());
        }
        Ok(was_signed_in)
    }
}
