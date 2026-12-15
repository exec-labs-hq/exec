//! At most one native presentation attempt for one saved, account-scoped inbox fact.
use crate::accounts::AccountAuthority;
use crate::native_notifications::{NativeNotice, NativeNotificationClient};
use crate::notification_readiness::HelperReadiness;
use exec_domain::auth_session::AuthSessionPort;
use exec_domain::loops::schedule::notifications::LoopNotificationDelivery;
use exec_domain::store::{notifications::DisplaySnapshot, Store};
use std::sync::Arc;

pub struct DaemonNotificationDelivery {
    client: Option<Arc<NativeNotificationClient>>,
    available: Arc<HelperReadiness>,
    accounts: Arc<AccountAuthority>,
}
impl DaemonNotificationDelivery {
    pub fn new(home: &std::path::Path, accounts: Arc<AccountAuthority>) -> Self {
        let helper = std::env::current_exe()
            .ok()
            .and_then(|exe| resolve_helper_bundle(&exe));
        Self {
            client: helper.map(|path| Arc::new(NativeNotificationClient::new(path, home))),
            available: Arc::new(HelperReadiness::default()),
            accounts,
        }
    }
}

fn resolve_helper_bundle(exe: &std::path::Path) -> Option<std::path::PathBuf> {
    exe.parent()
        .map(|dir| dir.join("../Helpers/exec-notify.app"))
        .filter(|path| path.is_dir())
}
impl LoopNotificationDelivery for DaemonNotificationDelivery {
    fn deliver<'a>(
        &'a self,
        store: &'a Arc<Store>,
        user_id: &'a str,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<(), &'static str>> + Send + 'a>>
    {
        Box::pin(async move {
            let Some(client) = self.client.clone() else {
                return Ok(());
            };
            let available = self.available.clone();
            let store = store.clone();
            let user = user_id.to_string();
            let accounts = self.accounts.clone();
            tokio::task::spawn_blocking(move || {
                let lease = accounts
                    .require(&user)
                    .map_err(|_| "notification_account_unavailable")?;
                available
                    .ensure_ready(std::time::Instant::now(), || {
                        client.ensure_running().map_err(|_| ())
                    })
                    .map_err(|_| "notification_helper_unavailable")?;
                if !available
                    .authorization_ready(std::time::Instant::now(), || {
                        client.authorization_readiness()
                    })
                    .map_err(|_| "notification_helper_unavailable")?
                {
                    return Ok(());
                }
                accounts
                    .validate(&lease)
                    .map_err(|_| "notification_account_changed")?;
                let rows = store
                    .claim_one_notification_banner(
                        &user,
                        30 * 60 * 1000,
                        chrono::Utc::now().timestamp_millis(),
                    )
                    .map_err(|_| "notification_claim_failed")?;
                for row in rows {
                    accounts
                        .validate(&lease)
                        .map_err(|_| "notification_account_changed")?;
                    let display = DisplaySnapshot::from_saved(&row.params)
                        .ok_or("notification_display_unavailable")?;
                    let notice = NativeNotice::new(&row.id, &display.title, &display.native_body)
                        .map_err(|_| "notification_display_unavailable")?;
                    // The durable claim was consumed. Uncertain submission is never retried.
                    client
                        .deliver_notice(&notice)
                        .map_err(|_| "notification_delivery_failed")?;
                }
                Ok(())
            })
            .await
            .map_err(|_| "notification_delivery_failed")?
        })
    }
}

#[cfg(test)]
#[path = "notification_delivery_tests.rs"]
mod tests;
