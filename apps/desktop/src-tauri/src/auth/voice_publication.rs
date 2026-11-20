//! A refreshed voice bearer is forwarded only while its native session is current.
use super::*;

impl AuthService {
    pub(crate) fn publish_boot_voice_session(
        &self,
        session: &NativeSession,
        bridge: &impl session_sync::SessionAuthBridge,
    ) -> Result<(), String> {
        self.publish_current_voice_session(session, || {
            bridge.update_auth(
                session.token.clone(),
                session.expires_at,
                session.generation,
            );
        })
    }

    pub(crate) fn publish_current_voice_session<T>(
        &self,
        expected: &NativeSession,
        publish: impl FnOnce() -> T,
    ) -> Result<T, String> {
        let _guard = self
            .transition_lock
            .lock()
            .map_err(|_| "auth_unavailable")?;
        self.require_auth_work(self.transition_epoch(), false)?;
        let current = self.session.read().map_err(|_| "auth_unavailable")?;
        if !current.as_ref().is_some_and(|session| {
            session.token == expected.token
                && session.generation == expected.generation
                && session.expires_at == expected.expires_at
                && session.expires_at > Utc::now().timestamp()
        }) {
            return Err("stale_voice_session".into());
        }
        drop(current);
        Ok(publish())
    }
}

impl session_sync::SessionAuthBridge for crate::VoiceInputBridge {
    fn update_auth(&self, token: String, expires_at: i64, generation: u64) {
        crate::VoiceInputBridge::update_auth(self, token, expires_at, generation);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    #[derive(Default)]
    struct BootBridge(Cell<usize>);
    impl session_sync::SessionAuthBridge for BootBridge {
        fn update_auth(&self, _: String, _: i64, _: u64) {
            self.0.set(self.0.get() + 1);
        }
    }

    fn user(id: &str) -> PublicUser {
        PublicUser {
            id: id.into(),
            email: String::new(),
            email_verified: false,
            display_name: String::new(),
            given_name: String::new(),
            family_name: String::new(),
            avatar_url: String::new(),
        }
    }

    #[tokio::test]
    async fn a_delayed_boot_result_cannot_publish_account_a_credentials_as_account_b() {
        let service = AuthService::new();
        let expiry = Utc::now().timestamp() + 600;
        service
            .synchronize("a".into(), expiry, user("a"), ActiveOrganization::default())
            .unwrap();
        let boot_result = service.ensure(0).await.unwrap();
        service.clear().unwrap();
        service
            .synchronize("b".into(), expiry, user("b"), ActiveOrganization::default())
            .unwrap();
        let bridge = BootBridge::default();
        assert_eq!(
            service.publish_boot_voice_session(&boot_result, &bridge),
            Err("stale_voice_session".into())
        );
        assert_eq!(bridge.0.get(), 0);
        let current = service.ensure(0).await.unwrap();
        service
            .publish_boot_voice_session(&current, &bridge)
            .unwrap();
        assert_eq!(bridge.0.get(), 1);
    }

    #[tokio::test]
    async fn a_delayed_refresh_cannot_publish_its_bearer_after_an_account_switch() {
        let service = AuthService::new();
        let expiry = Utc::now().timestamp() + 600;
        service
            .synchronize(
                "account-a".into(),
                expiry,
                user("a"),
                ActiveOrganization::default(),
            )
            .unwrap();
        let delayed = service.ensure(0).await.unwrap();
        service.clear().unwrap();
        service
            .synchronize(
                "account-b".into(),
                expiry,
                user("b"),
                ActiveOrganization::default(),
            )
            .unwrap();
        let forwarded = Cell::new(false);
        assert_eq!(
            service.publish_current_voice_session(&delayed, || forwarded.set(true)),
            Err("stale_voice_session".into())
        );
        assert!(!forwarded.get());
        let current = service.ensure(0).await.unwrap();
        service
            .publish_current_voice_session(&current, || {
                assert!(
                    service.transition_lock.try_lock().is_err(),
                    "publication and logout must share a lock"
                );
                forwarded.set(true);
            })
            .unwrap();
        assert!(forwarded.get());
    }
}
