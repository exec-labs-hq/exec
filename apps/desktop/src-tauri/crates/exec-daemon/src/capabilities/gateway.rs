//! Authenticated `DaemonCloudGateway` backed by `SessionAuthority` and dynamic OSS credentials.

use std::future::Future;
use std::path::Path;
use std::pin::Pin;
use std::sync::Arc;

use exec_domain::cloud_api::{send_authorized, CloudApiClient, CloudGateway, Request};
use exec_domain::loops::schedule::runner::CurrentUser;
use exec_domain::reliability::ServiceError;

use super::{cloud_unavailable, SessionAuthority};
use crate::accounts::oss_token::OSS_LOCAL_USER_ID;
use crate::accounts::AccountAuthority;

pub struct DaemonCloudGateway {
    sessions: Arc<SessionAuthority>,
    accounts: Option<Arc<AccountAuthority>>,
    client: Option<Arc<CloudApiClient>>,
}

impl DaemonCloudGateway {
    pub fn new(sessions: Arc<SessionAuthority>) -> Arc<Self> {
        Self::new_with_fallback(sessions, None)
    }

    pub fn new_with_fallback(
        sessions: Arc<SessionAuthority>,
        fallback_api_url: Option<&str>,
    ) -> Arc<Self> {
        let client = build_client(None, fallback_api_url);
        Arc::new(Self {
            sessions,
            accounts: None,
            client,
        })
    }

    pub fn new_for_data_root(
        sessions: Arc<SessionAuthority>,
        accounts: Arc<AccountAuthority>,
        data_root: &Path,
        fallback_api_url: Option<&str>,
    ) -> Arc<Self> {
        let client = build_client(Some(data_root), fallback_api_url);
        Arc::new(Self {
            sessions,
            accounts: Some(accounts),
            client,
        })
    }

    pub fn with_client(sessions: Arc<SessionAuthority>, client: CloudApiClient) -> Arc<Self> {
        Arc::new(Self {
            sessions,
            accounts: None,
            client: Some(Arc::new(client)),
        })
    }
}

fn build_client(
    data_root: Option<&Path>,
    fallback_api_url: Option<&str>,
) -> Option<Arc<CloudApiClient>> {
    std::env::var("EXEC_API_BASE_URL")
        .ok()
        .map(|u| u.trim().to_owned())
        .filter(|u| !u.is_empty())
        .and_then(|u| CloudApiClient::new(&u).ok())
        .or_else(|| fallback_api_url.and_then(|u| CloudApiClient::new(u).ok()))
        .or_else(|| CloudApiClient::from_environment_with_data_root(data_root).ok())
        .map(Arc::new)
}

impl CloudGateway for DaemonCloudGateway {
    fn send_bytes<'a>(
        &'a self,
        request: Request<'a>,
    ) -> Pin<Box<dyn Future<Output = Result<Vec<u8>, ServiceError>> + Send + 'a>> {
        Box::pin(async {
            match self.sessions.credential().await {
                Ok(mut credential) => {
                    if self
                        .sessions
                        .principal()
                        .is_some_and(|p| p.user_id == OSS_LOCAL_USER_ID)
                    {
                        if let Some(fresh) =
                            self.accounts.as_ref().and_then(|a| a.oss_local_token())
                        {
                            credential.bearer = fresh;
                        }
                    }
                    let client = credential
                        .issuer
                        .as_deref()
                        .or(self.client.as_deref())
                        .ok_or_else(cloud_unavailable)?;
                    send_authorized(client, &credential.bearer, request).await
                }
                Err(err) => {
                    let oss_active = crate::oss_backend::is_oss_mode_enabled()
                        && self
                            .accounts
                            .as_ref()
                            .and_then(|a| a.current_user_id())
                            .as_deref()
                            == Some(OSS_LOCAL_USER_ID);
                    if oss_active {
                        if let (Some(bearer), Some(client)) = (
                            self.accounts.as_ref().and_then(|a| a.oss_local_token()),
                            self.client.as_deref(),
                        ) {
                            return send_authorized(client, &bearer, request).await;
                        }
                    }
                    Err(err)
                }
            }
        })
    }
}
