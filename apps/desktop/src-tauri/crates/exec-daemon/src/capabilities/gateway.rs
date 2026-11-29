//! Authenticated `DaemonCloudGateway` backed by `SessionAuthority`.

use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;

use exec_domain::cloud_api::{send_authorized, CloudApiClient, CloudGateway, Request};
use exec_domain::reliability::ServiceError;

use super::{cloud_unavailable, SessionAuthority};

pub struct DaemonCloudGateway {
    sessions: Arc<SessionAuthority>,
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
        let client = std::env::var("EXEC_API_BASE_URL")
            .ok()
            .and_then(|u| CloudApiClient::new(u.trim()).ok())
            .or_else(|| fallback_api_url.and_then(|u| CloudApiClient::new(u).ok()))
            .or_else(|| CloudApiClient::from_environment().ok())
            .map(Arc::new);
        Arc::new(Self { sessions, client })
    }

    pub fn with_client(sessions: Arc<SessionAuthority>, client: CloudApiClient) -> Arc<Self> {
        Arc::new(Self {
            sessions,
            client: Some(Arc::new(client)),
        })
    }
}

impl CloudGateway for DaemonCloudGateway {
    fn send_bytes<'a>(
        &'a self,
        request: Request<'a>,
    ) -> Pin<Box<dyn Future<Output = Result<Vec<u8>, ServiceError>> + Send + 'a>> {
        Box::pin(async {
            let credential = self.sessions.credential().await?;
            let client = credential
                .issuer
                .as_deref()
                .or(self.client.as_deref())
                .ok_or_else(cloud_unavailable)?;
            send_authorized(client, &credential.bearer, request).await
        })
    }
}
