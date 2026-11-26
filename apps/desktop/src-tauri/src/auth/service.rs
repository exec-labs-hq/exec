use super::*;

impl AuthService {
    #[cfg(test)]
    pub fn new() -> Arc<Self> {
        Self::with_credential_root(None)
    }

    pub fn with_storage(data_root: &std::path::Path) -> Arc<Self> {
        let environment = if crate::qa::enabled() {
            "qa"
        } else if cfg!(debug_assertions) {
            "development"
        } else {
            "production"
        };
        Self::with_credential_root(Some(data_root.join("auth").join(environment)))
    }

    fn with_credential_root(root: Option<std::path::PathBuf>) -> Arc<Self> {
        let (session_changed, _) = watch::channel(());
        Arc::new(Self {
            session: RwLock::new(None),
            session_changed,
            pending_oauth_callback: RwLock::new(None),
            oauth_epoch: AtomicU64::new(0),
            logout_pending: AtomicBool::new(false),
            client_tokens: client_cache::ClientTokenCache::new(root),
            clerk_fapi_host: RwLock::new(None),
            transition_lock: Mutex::new(()),
            transition_generation: AtomicU64::new(1),
        })
    }

    /// Advisory only: a stored restoration record makes a returning session likely at launch.
    pub(crate) fn has_cached_client_record(&self) -> bool {
        self.client_tokens.has_record()
    }

    pub fn current_user_id(&self) -> Option<String> {
        self.session
            .read()
            .ok()?
            .as_ref()
            .map(|session| session.user.id.clone())
    }

    pub async fn ensure(&self, min_seconds: i64) -> Result<NativeSession, String> {
        let deadline = tokio::time::Instant::now() + Duration::from_secs(2);
        loop {
            match self.session_snapshot(min_seconds) {
                Err(error) if error == "auth_busy" && tokio::time::Instant::now() < deadline => {
                    tokio::time::sleep(Duration::from_millis(5)).await;
                }
                result => return result,
            }
        }
    }

    fn session_snapshot(&self, min_seconds: i64) -> Result<NativeSession, String> {
        let _guard = self
            .transition_lock
            .try_lock()
            .map_err(|error| match error {
                std::sync::TryLockError::WouldBlock => "auth_busy".to_string(),
                _ => "auth_unavailable".to_string(),
            })?;
        if self.logout_pending.load(Ordering::Acquire) {
            return Err("auth_logout_pending".into());
        }
        let session = self
            .session
            .read()
            .map_err(|_| "auth_unavailable".to_string())?;
        let session = session.as_ref().ok_or_else(|| "signed_out".to_string())?;
        if session.expires_at <= Utc::now().timestamp() + min_seconds {
            return Err("session_expiring".to_string());
        }
        Ok(NativeSession {
            token: session.token.clone(),
            expires_at: session.expires_at,
            generation: session.generation,
            active_organization_id: session.active_organization_id.clone(),
            active_organization_role: session.active_organization_role.clone(),
        })
    }

    /// Read the verified principal from one session snapshot.
    ///
    /// Consumers that need the user and organization together must use this
    /// method rather than independent accessors: a token refresh may replace
    /// the session between separate lock acquisitions.
    pub(crate) fn verified_principal_parts(
        &self,
    ) -> Option<(String, Option<String>, Option<String>)> {
        let session = self.session.read().ok()?;
        let session = session.as_ref()?;
        Some((
            session.user.id.clone(),
            session.active_organization_id.clone(),
            session.active_organization_role.clone(),
        ))
    }

    /// Public account data that execd stores alongside the verified id during
    /// a session publication. It never contains a bearer credential.
    pub(crate) fn public_user(&self) -> Option<PublicUser> {
        self.session
            .read()
            .ok()?
            .as_ref()
            .map(|session| session.user.clone())
    }

    pub(crate) fn subscribe_session_changes(&self) -> watch::Receiver<()> {
        self.session_changed.subscribe()
    }

    pub fn transition_epoch(&self) -> u64 {
        self.transition_generation.load(Ordering::Acquire)
    }

    /// Runs a short, synchronous effect that must settle before account retirement.
    pub(crate) fn commit_in_epoch<T>(
        &self,
        epoch: u64,
        commit: impl FnOnce() -> Result<T, exec_domain::reliability::ServiceError>,
    ) -> Result<T, exec_domain::reliability::ServiceError> {
        use exec_domain::reliability::ServiceError;
        let unavailable = || {
            ServiceError::new(
                "unavailable",
                "The workspace session changed. Try again.",
                true,
            )
        };
        let _guard = self.transition_lock.lock().map_err(|_| unavailable())?;
        self.require_auth_work(epoch, false)
            .map_err(|_| unavailable())?;
        commit()
    }

    /// Pending cleanup requires an explicit logout retry, rather than token work.
    /// Scoped provider revocation may continue while local cleanup remains fenced.
    pub(super) fn require_auth_work(&self, epoch: u64, logout: bool) -> Result<(), String> {
        if !logout && self.logout_pending.load(Ordering::Acquire) {
            return Err("auth_logout_pending".into());
        }
        if self.transition_epoch() != epoch {
            return Err("auth_stale".into());
        }
        Ok(())
    }

    pub(super) fn begin_oauth(&self) -> Result<(), String> {
        let _guard = self
            .transition_lock
            .lock()
            .map_err(|_| "auth_unavailable")?;
        self.require_auth_work(self.transition_epoch(), false)?;
        self.oauth_epoch
            .store(self.transition_epoch(), Ordering::Release);
        Ok(())
    }

    pub(super) fn record_oauth_callback(&self, callback: String) -> Result<(), String> {
        let _guard = self
            .transition_lock
            .lock()
            .map_err(|_| "auth_unavailable")?;
        let attempt = self.oauth_epoch.load(Ordering::Acquire);
        self.require_auth_work(attempt, false)?;
        if attempt == 0 || attempt != self.transition_epoch() {
            return Err("auth_stale".into());
        }
        *self
            .pending_oauth_callback
            .write()
            .map_err(|_| "auth_unavailable".to_string())? = Some(callback);
        Ok(())
    }

    pub(super) fn take_oauth_callback(&self) -> Result<Option<String>, String> {
        Ok(self
            .pending_oauth_callback
            .write()
            .map_err(|_| "auth_unavailable".to_string())?
            .take())
    }

    pub(super) fn bind_clerk_fapi_host(&self, host: &str) -> Result<bool, String> {
        let mut configured = self
            .clerk_fapi_host
            .write()
            .map_err(|_| "auth_unavailable".to_string())?;
        match configured.as_deref() {
            Some(existing) => Ok(existing == host),
            None => {
                *configured = Some(host.to_string());
                Ok(true)
            }
        }
    }
}

#[cfg(test)]
#[test]
fn commits_share_the_account_transition_lock_and_refuse_retired_epochs() {
    let service = AuthService::new();
    let epoch = service.transition_epoch();
    service
        .commit_in_epoch(epoch, || {
            assert!(service.transition_lock.try_lock().is_err());
            Ok(())
        })
        .unwrap();
    service.clear().unwrap();
    assert!(service
        .commit_in_epoch::<()>(epoch, || panic!("retired commit must not run"))
        .is_err());
}
